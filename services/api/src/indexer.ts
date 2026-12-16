/**
 * Keeps the database in step with the contract.
 *
 * 1. On start, walks every bounty id and copies its state (`get_bounty`,
 *    `get_submission`, `get_reveal`). This covers anything older than the
 *    RPC's event window (about 7 days on testnet).
 * 2. Then tails contract events with a saved cursor. Each event is stored for
 *    history, and the bounty it touches is read back from the contract, so
 *    rows always hold contract state rather than values pieced together
 *    from events.
 * 3. Every minute it re-reads unfinished bounties as a safety net and
 *    retries specs that could not be loaded.
 */
import type { ChainReader, ChainSubmission, ContractEvent } from "./chain.ts";
import type { Db } from "./db.ts";
import { loadSpec, type SpecFetcher } from "./specs.ts";

const CURSOR = "events_cursor";
const LEDGER_TIME = "ledger_time";
const LEDGER_SEQ = "ledger_seq";
const PAGE_LIMIT = 200;
const MAX_PAGES_PER_TICK = 30;

export interface IndexerOptions {
  pollMs?: number;
  resyncMs?: number;
  log?: (message: string) => void;
  /** Called with each batch of new events (the live console relay listens here). */
  onEvents?: (events: ContractEvent[]) => void;
}

/** Ledger sequence inside an RPC paging cursor (a TOID: ledger << 32 | ...). */
export function cursorLedger(cursor: string): number {
  const toid = cursor.split("-")[0] ?? "0";
  return Number(BigInt(toid) >> 32n);
}

function isOutOfRange(error: unknown): boolean {
  const message = String((error as Error)?.message ?? error);
  return /ledger range|must be between|cursor|out of range/i.test(message);
}

export class Indexer {
  private readonly chain: ChainReader;
  private readonly db: Db;
  private readonly fetchSpec: SpecFetcher;
  private readonly pollMs: number;
  private readonly resyncMs: number;
  private readonly log: (message: string) => void;
  private readonly onEvents: (events: ContractEvent[]) => void;
  private lastResync = 0;

  constructor(chain: ChainReader, db: Db, fetchSpec: SpecFetcher, options: IndexerOptions = {}) {
    this.chain = chain;
    this.db = db;
    this.fetchSpec = fetchSpec;
    this.pollMs = options.pollMs ?? 5000;
    this.resyncMs = options.resyncMs ?? 60_000;
    this.log = options.log ?? (() => {});
    this.onEvents = options.onEvents ?? (() => {});
  }

  /** Network time in unix seconds (the local clock can be off; deadlines use ledger time). */
  ledgerTime(): number {
    return Number(this.db.getMeta(LEDGER_TIME) ?? Math.floor(Date.now() / 1000));
  }

  async updateLedger(): Promise<void> {
    const ledger = await this.chain.latestLedger();
    this.db.setMeta(LEDGER_SEQ, String(ledger.sequence));
    if (ledger.closeTime) this.db.setMeta(LEDGER_TIME, String(ledger.closeTime));
  }

  /** Reads one bounty and its submissions and reveal from the contract. */
  async refreshBounty(id: number): Promise<void> {
    const bounty = await this.chain.getBounty(id);
    const submissions: ChainSubmission[] = [];
    for (let sid = 1; sid <= bounty.submissionCount; sid++) {
      // Scored submissions never change again.
      if (!this.db.hasSubmission(id, sid, true)) submissions.push(await this.chain.getSubmission(id, sid));
    }
    const finished = bounty.status === "Settled" || bounty.status === "Refunded";
    const reveal = finished && !this.db.reveal(id) ? await this.chain.getReveal(id) : null;

    this.db.transaction(() => {
      this.db.upsertBounty(bounty, Math.floor(Date.now() / 1000));
      for (const s of submissions) this.db.upsertSubmission(s);
      if (reveal) this.db.upsertReveal(id, reveal);
    });

    if (this.db.getBounty(id)?.spec === null) await this.loadSpec(id, bounty.specUri);
  }

  private async loadSpec(id: number, uri: string): Promise<void> {
    const previous = this.db.getBounty(id)?.specError ?? null;
    const loaded = await loadSpec(uri, this.fetchSpec);
    this.db.setSpec(id, loaded.spec, loaded.summary, loaded.error);
    // Retries are quiet unless the reason changes.
    if (loaded.error && loaded.error !== previous) this.log(`bounty ${id}: spec not loaded (${loaded.error})`);
  }

  /** Copies every bounty that is new or can still change. */
  async syncState(): Promise<number> {
    const count = await this.chain.bountyCount();
    const known = new Set(this.db.bountyIds());
    const unfinished = new Set(this.db.unfinishedBountyIds());
    let refreshed = 0;
    for (let id = 1; id <= count; id++) {
      if (known.has(id) && !unfinished.has(id)) continue;
      await this.refreshBounty(id);
      refreshed++;
    }
    // Specs can be uploaded after the bounty is created: retry missing ones.
    for (const row of this.db.bountiesWithoutSpec()) {
      if (known.has(row.id) && !unfinished.has(row.id)) await this.loadSpec(row.id, row.specUri);
    }
    this.lastResync = Date.now();
    return refreshed;
  }

  /** Reads new events, stores them, and refreshes the bounties they touch. */
  async pollEvents(): Promise<ContractEvent[]> {
    const fresh: ContractEvent[] = [];
    let cursor = this.db.getMeta(CURSOR);
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      let result;
      try {
        result = cursor
          ? await this.chain.events({ cursor }, PAGE_LIMIT)
          : await this.chain.events({ startLedger: (await this.chain.oldestLedger()) + 1 }, PAGE_LIMIT);
      } catch (error) {
        if (!cursor || !isOutOfRange(error)) throw error;
        // The saved cursor fell out of the RPC's window: catch up from state.
        this.log("event cursor expired; resyncing from contract state");
        this.db.setMeta(CURSOR, "");
        cursor = null;
        await this.syncState();
        continue;
      }

      // Refresh for every event in the page, not just new ones: if a refresh
      // failed last time, the cursor was not saved and this page comes again.
      const touched = new Set<number>();
      for (const event of result.events) {
        if (this.db.insertEvent(event)) fresh.push(event);
        touched.add(event.bountyId);
      }
      for (const id of touched) await this.refreshBounty(id);
      this.db.setMeta(CURSOR, result.cursor);
      cursor = result.cursor;

      const caughtUp = result.events.length < PAGE_LIMIT && cursorLedger(result.cursor) >= result.latestLedger - 1;
      if (caughtUp) break;
    }
    return fresh;
  }

  async tick(): Promise<ContractEvent[]> {
    await this.updateLedger();
    const events = await this.pollEvents();
    if (Date.now() - this.lastResync >= this.resyncMs) await this.syncState();
    return events;
  }

  /** Initial sync, then polls until the signal aborts. Errors are logged and retried. */
  async run(signal: AbortSignal): Promise<void> {
    let delay = this.pollMs;
    let started = false;
    while (!signal.aborted) {
      try {
        if (!started) {
          await this.updateLedger();
          const refreshed = await this.syncState();
          this.log(`synced ${refreshed} bounties from contract state`);
          started = true;
        }
        const events = await this.tick();
        for (const e of events) this.log(`event ${e.type} bounty=${e.bountyId} tx=${e.txHash.slice(0, 12)}`);
        if (events.length) this.onEvents(events);
        delay = this.pollMs;
      } catch (error) {
        this.log(`indexer error: ${describeError(error)}`);
        delay = Math.min(delay * 2, 60_000);
      }
      await sleep(delay, signal);
    }
  }
}

/** Error message plus its cause: fetch reports only "fetch failed" without it. */
export function describeError(error: unknown): string {
  const e = error as Error & { cause?: unknown };
  const cause = e?.cause as (Error & { code?: string }) | undefined;
  return cause ? `${e.message} (${cause.code ?? cause.message ?? String(cause)})` : String(e?.message ?? error);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

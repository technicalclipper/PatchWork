/** In-memory stand-ins for the chain, shared by the tests. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ContractError,
  type AgentStats,
  type ChainBounty,
  type ChainConfig,
  type ChainReader,
  type ChainReveal,
  type ChainSubmission,
  type ContractEvent,
  type EventPage,
  type LedgerInfo,
} from "../src/chain.ts";

export const OWNER = "GBJ7FVD3BC6PEEQ7TPQWVZQHG3GYEDFYPL5ITS5EZQBBYDOYVKUCME43";
export const AGENT = "GCRBUAEJ7GZP72C5EXBU4ZQXVJO4HHMMV3KKNXKWWVPNUUQKHZC5CAVJ";
export const NOW = 1_800_000_000;

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "patchwork-api-"));
}

export function bounty(id: number, overrides: Partial<ChainBounty> = {}): ChainBounty {
  return {
    id,
    owner: OWNER,
    reward: "1000000000",
    entryFee: "5000000",
    targetScore: 8000,
    maxRegression: 200,
    testHash: "ab".repeat(32),
    modelUri: "hf://Qwen/Qwen2.5-0.5B-Instruct",
    specUri: `patchwork://specs/${id}.json`,
    minLevel: 0,
    deadline: NOW + 3600,
    ownerPubkey: "cd".repeat(32),
    createdAt: NOW - 60,
    status: "Open",
    entryCount: 0,
    submissionCount: 0,
    scoredCount: 0,
    leader: null,
    leaderScore: 0,
    winner: null,
    ownerKey: null,
    ...overrides,
  };
}

export function submission(bountyId: number, id: number, overrides: Partial<ChainSubmission> = {}): ChainSubmission {
  return {
    bountyId,
    id,
    agent: AGENT,
    fixHash: "ef".repeat(32),
    blobUri: `patchwork://fixes/${"ef".repeat(32)}.sealed`,
    sealedKey: "00".repeat(80),
    submittedAt: NOW,
    score: null,
    regression: null,
    clean: false,
    eligible: false,
    ...overrides,
  };
}

let eventSeq = 0;

export function event(type: string, bountyId: number, account: string | null, data: Record<string, unknown> = {}, ledger = 100): ContractEvent {
  eventSeq++;
  return {
    id: `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(eventSeq).padStart(10, "0")}`,
    ledger,
    closedAt: "2026-12-14T00:00:00Z",
    txHash: `${eventSeq.toString(16).padStart(64, "0")}`,
    type,
    bountyId,
    account,
    data,
  };
}

/** A contract you can edit directly; events are served one page per call. */
export class FakeChain implements ChainReader {
  bounties = new Map<number, ChainBounty>();
  subs = new Map<string, ChainSubmission>();
  reveals = new Map<number, ChainReveal>();
  log: ContractEvent[] = [];
  latest = 1000;
  oldest = 10;
  closeTime = NOW;
  /** When set, calls with a cursor fail as if it fell out of the RPC window. */
  expireCursors = false;
  calls: string[] = [];

  addBounty(b: ChainBounty): void {
    this.bounties.set(b.id, b);
  }

  addSubmission(s: ChainSubmission): void {
    this.subs.set(`${s.bountyId}/${s.id}`, s);
  }

  async bountyCount(): Promise<number> {
    return Math.max(0, ...this.bounties.keys());
  }

  async getBounty(id: number): Promise<ChainBounty> {
    this.calls.push(`get_bounty ${id}`);
    const b = this.bounties.get(id);
    if (!b) throw new ContractError(1);
    return structuredClone(b);
  }

  async getSubmission(bountyId: number, id: number): Promise<ChainSubmission> {
    this.calls.push(`get_submission ${bountyId}/${id}`);
    const s = this.subs.get(`${bountyId}/${id}`);
    if (!s) throw new ContractError(13);
    return structuredClone(s);
  }

  async getReveal(bountyId: number): Promise<ChainReveal | null> {
    return this.reveals.get(bountyId) ?? null;
  }

  async getAgentStats(): Promise<AgentStats> {
    return { entries: 1, submissions: 1, scored: 1, clean: 1, wins: 1, earned: "1000000000" };
  }

  async agentLevel(): Promise<number> {
    return 1;
  }

  /** "bounty/agent" -> submissions used. */
  entries = new Map<string, number>();

  async getEntry(bountyId: number, agent: string): Promise<number | null> {
    return this.entries.get(`${bountyId}/${agent}`) ?? null;
  }

  async getConfig(): Promise<ChainConfig> {
    return { admin: OWNER, evaluator: OWNER, treasury: OWNER, token: "C".padEnd(56, "A") };
  }

  async latestLedger(): Promise<LedgerInfo> {
    return { sequence: this.latest, closeTime: this.closeTime };
  }

  async oldestLedger(): Promise<number> {
    return this.oldest;
  }

  async events(from: { startLedger: number } | { cursor: string }, limit = 200): Promise<EventPage> {
    let start: number;
    if ("cursor" in from) {
      if (this.expireCursors) throw new Error("cursor out of range: startLedger must be within the ledger range");
      // Ids are zero-padded, so string order is event order.
      start = this.log.findIndex((e) => e.id > from.cursor);
      if (start < 0) start = this.log.length;
    } else {
      start = this.log.findIndex((e) => e.ledger >= from.startLedger);
      if (start < 0) start = this.log.length;
    }
    const events = this.log.slice(start, start + limit);
    const last = events.at(-1);
    // Past the end: a cursor at the latest ledger, like the real RPC.
    const cursor = last ? last.id : `${(BigInt(this.latest) << 32n).toString().padStart(19, "0")}-4294967295`;
    return { events, cursor, latestLedger: this.latest };
  }
}

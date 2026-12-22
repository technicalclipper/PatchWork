/**
 * Local SQLite copy of the contract state, for fast listing and history.
 * The chain is the source of truth: rows are only ever written from values
 * read back from the contract or from its events.
 */
import type { RepBounty, ReputationInput } from "./reputation.ts";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ChainBounty, ChainReveal, ChainSubmission, ContractEvent } from "./chain.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bounties (
  id               INTEGER PRIMARY KEY,
  owner            TEXT NOT NULL,
  reward           TEXT NOT NULL,
  reward_sort      REAL NOT NULL,
  entry_fee        TEXT NOT NULL,
  target_score     INTEGER NOT NULL,
  max_regression   INTEGER NOT NULL,
  test_hash        TEXT NOT NULL,
  model_uri        TEXT NOT NULL,
  spec_uri         TEXT NOT NULL,
  min_level        INTEGER NOT NULL,
  deadline         INTEGER NOT NULL,
  owner_pubkey     TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  status           TEXT NOT NULL,
  entry_count      INTEGER NOT NULL,
  submission_count INTEGER NOT NULL,
  scored_count     INTEGER NOT NULL,
  leader           INTEGER,
  leader_score     INTEGER NOT NULL,
  winner           INTEGER,
  owner_key        TEXT,
  spec             TEXT,
  spec_error       TEXT,
  title            TEXT,
  task             TEXT,
  synced_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bounties_status ON bounties (status, deadline);
CREATE INDEX IF NOT EXISTS bounties_owner ON bounties (owner);

CREATE TABLE IF NOT EXISTS submissions (
  bounty_id    INTEGER NOT NULL,
  id           INTEGER NOT NULL,
  agent        TEXT NOT NULL,
  fix_hash     TEXT NOT NULL,
  blob_uri     TEXT NOT NULL,
  sealed_key   TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  score        INTEGER,
  regression   INTEGER,
  clean        INTEGER NOT NULL,
  eligible     INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, id)
);
CREATE INDEX IF NOT EXISTS submissions_agent ON submissions (agent);

CREATE TABLE IF NOT EXISTS entries (
  bounty_id     INTEGER NOT NULL,
  agent         TEXT NOT NULL,
  entry_fee     TEXT NOT NULL,
  paid_on_chain INTEGER NOT NULL,
  tx_hash       TEXT NOT NULL,
  closed_at     TEXT NOT NULL,
  PRIMARY KEY (bounty_id, agent)
);
CREATE INDEX IF NOT EXISTS entries_agent ON entries (agent);

CREATE TABLE IF NOT EXISTS reveals (
  bounty_id   INTEGER PRIMARY KEY,
  test_uri    TEXT NOT NULL,
  salt        TEXT NOT NULL,
  revealed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id        TEXT PRIMARY KEY,
  ledger    INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  tx_hash   TEXT NOT NULL,
  type      TEXT NOT NULL,
  bounty_id INTEGER NOT NULL,
  account   TEXT,
  data      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_bounty ON events (bounty_id, id);
CREATE INDEX IF NOT EXISTS events_account ON events (account, id);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Entry fees paid over x402. entry_tx is NULL if register_entry failed after
-- payment (shown by GET /payments so it can be fixed by hand).
CREATE TABLE IF NOT EXISTS x402_payments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  bounty_id  INTEGER NOT NULL,
  agent      TEXT NOT NULL,
  amount     TEXT NOT NULL,
  payment_tx TEXT NOT NULL,
  entry_tx   TEXT,
  error      TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS x402_payments_agent ON x402_payments (agent);

-- Upload grants per signer, for the daily quota.
CREATE TABLE IF NOT EXISTS upload_grants (
  address TEXT NOT NULL,
  sha256  TEXT NOT NULL,
  kind    TEXT NOT NULL,
  size    INTEGER NOT NULL,
  day     TEXT NOT NULL,
  PRIMARY KEY (address, sha256)
);
CREATE INDEX IF NOT EXISTS upload_grants_day ON upload_grants (address, day);

-- Live console events pushed by agent runners (training history).
CREATE TABLE IF NOT EXISTS live_events (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,
  run   TEXT,
  type  TEXT NOT NULL,
  at    INTEGER NOT NULL,
  data  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS live_events_agent ON live_events (agent, id);
`;

/** Status a client should see: open bounties past the deadline are being scored. */
export type Status = "open" | "scoring" | "settled" | "refunded";

export interface SpecSummary {
  title: string | null;
  task: string | null;
}

export interface BountyRow extends ChainBounty {
  spec: Record<string, unknown> | null;
  specError: string | null;
  title: string | null;
  task: string | null;
}

export interface EventRow {
  id: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  type: string;
  bountyId: number;
  account: string | null;
  data: Record<string, unknown>;
}

export interface EntryRow {
  bountyId: number;
  agent: string;
  entryFee: string;
  paidOnChain: boolean;
  txHash: string;
  closedAt: string;
}

export interface LiveRow {
  id: number;
  agent: string;
  run: string | null;
  type: string;
  /** Server receive time, unix milliseconds. */
  at: number;
  data: Record<string, unknown>;
}

export interface BountyFilter {
  status?: Status | "all";
  task?: string;
  /** Minimum reward in token units (stroops for 7 decimals). */
  minReward?: bigint;
  owner?: string;
  sort?: "newest" | "reward" | "deadline";
  limit?: number;
  offset?: number;
}

type Row = Record<string, SQLInputValue>;

export function effectiveStatus(status: string, deadline: number, now: number): Status {
  if (status === "Settled") return "settled";
  if (status === "Refunded") return "refunded";
  return deadline <= now ? "scoring" : "open";
}

export class Db {
  readonly sql: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.sql = new DatabaseSync(path);
    this.sql.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.sql.exec(SCHEMA);
  }

  close(): void {
    this.sql.close();
  }

  // ---- meta -------------------------------------------------------------

  getMeta(key: string): string | null {
    const row = this.sql.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.sql
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  // ---- writes -----------------------------------------------------------

  transaction<T>(fn: () => T): T {
    this.sql.exec("BEGIN");
    try {
      const result = fn();
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  upsertBounty(b: ChainBounty, syncedAt: number): void {
    this.sql
      .prepare(
        `INSERT INTO bounties (id, owner, reward, reward_sort, entry_fee, target_score, max_regression, test_hash,
           model_uri, spec_uri, min_level, deadline, owner_pubkey, created_at, status, entry_count,
           submission_count, scored_count, leader, leader_score, winner, owner_key, synced_at)
         VALUES (:id, :owner, :reward, :reward_sort, :entry_fee, :target_score, :max_regression, :test_hash,
           :model_uri, :spec_uri, :min_level, :deadline, :owner_pubkey, :created_at, :status, :entry_count,
           :submission_count, :scored_count, :leader, :leader_score, :winner, :owner_key, :synced_at)
         ON CONFLICT (id) DO UPDATE SET
           status = excluded.status, entry_count = excluded.entry_count,
           submission_count = excluded.submission_count, scored_count = excluded.scored_count,
           leader = excluded.leader, leader_score = excluded.leader_score, winner = excluded.winner,
           owner_key = excluded.owner_key, synced_at = excluded.synced_at`,
      )
      .run({
        id: b.id,
        owner: b.owner,
        reward: b.reward,
        reward_sort: Number(b.reward),
        entry_fee: b.entryFee,
        target_score: b.targetScore,
        max_regression: b.maxRegression,
        test_hash: b.testHash,
        model_uri: b.modelUri,
        spec_uri: b.specUri,
        min_level: b.minLevel,
        deadline: b.deadline,
        owner_pubkey: b.ownerPubkey,
        created_at: b.createdAt,
        // "Scoring" is derived from the deadline, never stored.
        status: b.status === "Scoring" ? "Open" : b.status,
        entry_count: b.entryCount,
        submission_count: b.submissionCount,
        scored_count: b.scoredCount,
        leader: b.leader,
        leader_score: b.leaderScore,
        winner: b.winner,
        owner_key: b.ownerKey,
        synced_at: syncedAt,
      } satisfies Row);
  }

  setSpec(bountyId: number, spec: Record<string, unknown> | null, summary: SpecSummary, error: string | null): void {
    this.sql
      .prepare("UPDATE bounties SET spec = ?, title = ?, task = ?, spec_error = ? WHERE id = ?")
      .run(spec ? JSON.stringify(spec) : null, summary.title, summary.task, error, bountyId);
  }

  upsertSubmission(s: ChainSubmission): void {
    this.sql
      .prepare(
        `INSERT INTO submissions (bounty_id, id, agent, fix_hash, blob_uri, sealed_key, submitted_at,
           score, regression, clean, eligible)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (bounty_id, id) DO UPDATE SET
           score = excluded.score, regression = excluded.regression,
           clean = excluded.clean, eligible = excluded.eligible`,
      )
      .run(s.bountyId, s.id, s.agent, s.fixHash, s.blobUri, s.sealedKey, s.submittedAt,
        s.score, s.regression, s.clean ? 1 : 0, s.eligible ? 1 : 0);
  }

  upsertReveal(bountyId: number, r: ChainReveal): void {
    this.sql
      .prepare(
        `INSERT INTO reveals (bounty_id, test_uri, salt, revealed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (bounty_id) DO NOTHING`,
      )
      .run(bountyId, r.testUri, r.salt, r.revealedAt);
  }

  /** Stores an event once. Returns false if it was already stored. */
  insertEvent(e: ContractEvent): boolean {
    const result = this.sql
      .prepare(
        `INSERT INTO events (id, ledger, closed_at, tx_hash, type, bounty_id, account, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .run(e.id, e.ledger, e.closedAt, e.txHash, e.type, e.bountyId, e.account, JSON.stringify(e.data));
    if (result.changes === 0) return false;
    if (e.type === "entry_registered" && e.account) {
      this.sql
        .prepare(
          `INSERT INTO entries (bounty_id, agent, entry_fee, paid_on_chain, tx_hash, closed_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (bounty_id, agent) DO NOTHING`,
        )
        .run(e.bountyId, e.account, String(e.data.entry_fee ?? "0"), e.data.paid_on_chain ? 1 : 0, e.txHash, e.closedAt);
    }
    return true;
  }

  // ---- reads ------------------------------------------------------------

  getBounty(id: number): BountyRow | null {
    const row = this.sql.prepare("SELECT * FROM bounties WHERE id = ?").get(id) as Row | undefined;
    return row ? bountyFromRow(row) : null;
  }

  /** Bounty ids whose state can still change (not settled or refunded, or not yet revealed). */
  unfinishedBountyIds(): number[] {
    const rows = this.sql
      .prepare(
        `SELECT b.id FROM bounties b LEFT JOIN reveals r ON r.bounty_id = b.id
         WHERE b.status = 'Open' OR r.bounty_id IS NULL ORDER BY b.id`,
      )
      .all() as { id: number }[];
    return rows.map((r) => r.id);
  }

  bountiesWithoutSpec(): { id: number; specUri: string }[] {
    return (this.sql.prepare("SELECT id, spec_uri FROM bounties WHERE spec IS NULL ORDER BY id").all() as Row[]).map(
      (r) => ({ id: Number(r.id), specUri: String(r.spec_uri) }),
    );
  }

  bountyIds(): number[] {
    return (this.sql.prepare("SELECT id FROM bounties ORDER BY id").all() as { id: number }[]).map((r) => r.id);
  }

  listBounties(filter: BountyFilter, now: number): { items: BountyRow[]; total: number } {
    const where: string[] = [];
    // node:sqlite rejects named parameters the statement does not use.
    const params: Record<string, SQLInputValue> = {};
    switch (filter.status ?? "open") {
      case "open":
        where.push("status = 'Open' AND deadline > :now");
        params.now = now;
        break;
      case "scoring":
        where.push("status = 'Open' AND deadline <= :now");
        params.now = now;
        break;
      case "settled":
        where.push("status = 'Settled'");
        break;
      case "refunded":
        where.push("status = 'Refunded'");
        break;
      case "all":
        break;
    }
    if (filter.task) {
      where.push("task = :task");
      params.task = filter.task;
    }
    if (filter.owner) {
      where.push("owner = :owner");
      params.owner = filter.owner;
    }
    const order = {
      newest: "id DESC",
      reward: "reward_sort DESC, id DESC",
      deadline: "deadline ASC, id ASC",
    }[filter.sort ?? "newest"];
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    let rows = (this.sql.prepare(`SELECT * FROM bounties ${clause} ORDER BY ${order}`).all(params) as Row[]).map(
      bountyFromRow,
    );
    if (filter.minReward !== undefined) {
      // Rewards are i128 strings; compare exactly as bigints.
      const min = filter.minReward;
      rows = rows.filter((b) => BigInt(b.reward) >= min);
    }
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 50;
    return { items: rows.slice(offset, offset + limit), total: rows.length };
  }

  submissions(bountyId: number): ChainSubmission[] {
    return (this.sql.prepare("SELECT * FROM submissions WHERE bounty_id = ? ORDER BY id").all(bountyId) as Row[]).map(
      submissionFromRow,
    );
  }

  hasSubmission(bountyId: number, id: number, scored: boolean): boolean {
    const row = this.sql
      .prepare(`SELECT 1 FROM submissions WHERE bounty_id = ? AND id = ? ${scored ? "AND score IS NOT NULL" : ""}`)
      .get(bountyId, id);
    return row !== undefined;
  }

  agentSubmissions(agent: string): ChainSubmission[] {
    return (
      this.sql.prepare("SELECT * FROM submissions WHERE agent = ? ORDER BY submitted_at DESC").all(agent) as Row[]
    ).map(submissionFromRow);
  }

  entries(filter: { bountyId?: number; agent?: string }): EntryRow[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.bountyId !== undefined) {
      where.push("bounty_id = ?");
      params.push(filter.bountyId);
    }
    if (filter.agent !== undefined) {
      where.push("agent = ?");
      params.push(filter.agent);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return (this.sql.prepare(`SELECT * FROM entries ${clause} ORDER BY closed_at`).all(...params) as Row[]).map(
      (r) => ({
        bountyId: Number(r.bounty_id),
        agent: String(r.agent),
        entryFee: String(r.entry_fee),
        paidOnChain: r.paid_on_chain === 1,
        txHash: String(r.tx_hash),
        closedAt: String(r.closed_at),
      }),
    );
  }

  /** Everything reputation is computed from (see reputation.ts). */
  reputationInput(): ReputationInput {
    const bounties = new Map<number, RepBounty>();
    for (const r of this.sql
      .prepare("SELECT id, owner, reward, target_score, deadline, status, winner, title, task FROM bounties")
      .all() as Row[]) {
      bounties.set(Number(r.id), {
        id: Number(r.id),
        owner: String(r.owner),
        reward: String(r.reward),
        targetScore: Number(r.target_score),
        deadline: Number(r.deadline),
        status: r.status as RepBounty["status"],
        winner: r.winner === null ? null : Number(r.winner),
        title: r.title === null ? null : String(r.title),
        task: r.task === null ? null : String(r.task),
      });
    }
    const submissions = new Map<number, ChainSubmission[]>();
    for (const id of bounties.keys()) submissions.set(id, this.submissions(id));
    return { bounties, submissions, entries: this.entries({}) };
  }

  /** Every agent that entered or submitted to any bounty. */
  agentAddresses(): string[] {
    return (this.sql.prepare("SELECT agent FROM entries UNION SELECT agent FROM submissions").all() as Row[]).map((r) => String(r.agent));
  }

  reveal(bountyId: number): ChainReveal | null {
    const r = this.sql.prepare("SELECT * FROM reveals WHERE bounty_id = ?").get(bountyId) as Row | undefined;
    return r ? { testUri: String(r.test_uri), salt: String(r.salt), revealedAt: Number(r.revealed_at) } : null;
  }

  /** Newest first. `before` is an event id for paging. */
  events(filter: { bountyId?: number; account?: string; owner?: string; types?: string[]; before?: string; limit?: number }): EventRow[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.bountyId !== undefined) {
      where.push("bounty_id = ?");
      params.push(filter.bountyId);
    }
    if (filter.account !== undefined) {
      where.push("account = ?");
      params.push(filter.account);
    }
    if (filter.owner !== undefined) {
      where.push("bounty_id IN (SELECT id FROM bounties WHERE owner = ?)");
      params.push(filter.owner);
    }
    if (filter.types?.length) {
      where.push(`type IN (${filter.types.map(() => "?").join(", ")})`);
      params.push(...filter.types);
    }
    if (filter.before !== undefined) {
      where.push("id < ?");
      params.push(filter.before);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    params.push(filter.limit ?? 50);
    return (this.sql.prepare(`SELECT * FROM events ${clause} ORDER BY id DESC LIMIT ?`).all(...params) as Row[]).map(
      (r) => ({
        id: String(r.id),
        ledger: Number(r.ledger),
        closedAt: String(r.closed_at),
        txHash: String(r.tx_hash),
        type: String(r.type),
        bountyId: Number(r.bounty_id),
        account: r.account === null ? null : String(r.account),
        data: JSON.parse(String(r.data)) as Record<string, unknown>,
      }),
    );
  }

  // ---- x402 payments ------------------------------------------------------

  recordPayment(p: { bountyId: number; agent: string; amount: string; paymentTx: string; entryTx: string | null; error: string | null }): void {
    this.sql
      .prepare(
        `INSERT INTO x402_payments (bounty_id, agent, amount, payment_tx, entry_tx, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.bountyId, p.agent, p.amount, p.paymentTx, p.entryTx, p.error, Math.floor(Date.now() / 1000));
  }

  payments(filter: { agent?: string; failedOnly?: boolean }): Record<string, unknown>[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (filter.agent) {
      where.push("agent = ?");
      params.push(filter.agent);
    }
    if (filter.failedOnly) where.push("entry_tx IS NULL");
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return (this.sql.prepare(`SELECT * FROM x402_payments ${clause} ORDER BY id DESC LIMIT 200`).all(...params) as Row[]).map(
      (r) => ({
        bountyId: Number(r.bounty_id),
        agent: String(r.agent),
        amount: String(r.amount),
        paymentTx: String(r.payment_tx),
        entryTx: r.entry_tx === null ? null : String(r.entry_tx),
        error: r.error === null ? null : String(r.error),
        createdAt: Number(r.created_at),
      }),
    );
  }

  // ---- upload quota ---------------------------------------------------------

  /** Records a grant; returns the signer's total granted bytes for the day including it. */
  grantUpload(address: string, sha256: string, kind: string, size: number, day: string): number {
    this.sql
      .prepare(
        `INSERT INTO upload_grants (address, sha256, kind, size, day) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (address, sha256) DO NOTHING`,
      )
      .run(address, sha256, kind, size, day);
    return this.uploadedToday(address, day);
  }

  uploadedToday(address: string, day: string): number {
    const row = this.sql
      .prepare("SELECT COALESCE(SUM(size), 0) AS total FROM upload_grants WHERE address = ? AND day = ?")
      .get(address, day) as { total: number };
    return Number(row.total);
  }

  hasUploadGrant(address: string, sha256: string): boolean {
    return this.sql.prepare("SELECT 1 FROM upload_grants WHERE address = ? AND sha256 = ?").get(address, sha256) !== undefined;
  }

  // ---- live console history -------------------------------------------------

  insertLive(agent: string, run: string | null, type: string, at: number, data: Record<string, unknown>): number {
    const result = this.sql
      .prepare("INSERT INTO live_events (agent, run, type, at, data) VALUES (?, ?, ?, ?, ?)")
      .run(agent, run, type, at, JSON.stringify(data));
    return Number(result.lastInsertRowid);
  }

  /** Oldest first. `before` pages backwards from the newest. */
  liveEvents(agent: string, filter: { run?: string; before?: number; limit?: number }): LiveRow[] {
    const where = ["agent = ?"];
    const params: SQLInputValue[] = [agent];
    if (filter.run !== undefined) {
      where.push("run = ?");
      params.push(filter.run);
    }
    if (filter.before !== undefined) {
      where.push("id < ?");
      params.push(filter.before);
    }
    params.push(filter.limit ?? 200);
    const rows = this.sql
      .prepare(`SELECT * FROM live_events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`)
      .all(...params) as Row[];
    return rows.reverse().map((r) => ({
      id: Number(r.id),
      agent: String(r.agent),
      run: r.run === null ? null : String(r.run),
      type: String(r.type),
      at: Number(r.at),
      data: JSON.parse(String(r.data)) as Record<string, unknown>,
    }));
  }

  /** One row per run: the training history list. */
  liveRuns(agent: string): { run: string; events: number; startedAt: number; lastAt: number }[] {
    return (
      this.sql
        .prepare(
          `SELECT run, COUNT(*) AS events, MIN(at) AS started_at, MAX(at) AS last_at FROM live_events
           WHERE agent = ? AND run IS NOT NULL GROUP BY run ORDER BY last_at DESC LIMIT 100`,
        )
        .all(agent) as Row[]
    ).map((r) => ({ run: String(r.run), events: Number(r.events), startedAt: Number(r.started_at), lastAt: Number(r.last_at) }));
  }

  stats(now: number): { bounties: number; open: number; settled: number; paidOut: string; submissions: number } {
    const counts = this.sql
      .prepare(
        `SELECT COUNT(*) AS bounties,
           SUM(CASE WHEN status = 'Open' AND deadline > ? THEN 1 ELSE 0 END) AS open,
           SUM(CASE WHEN status = 'Settled' THEN 1 ELSE 0 END) AS settled
         FROM bounties`,
      )
      .get(now) as { bounties: number; open: number | null; settled: number | null };
    const payouts = this.sql.prepare("SELECT data FROM events WHERE type = 'settled'").all() as { data: string }[];
    const paidOut = payouts.reduce((sum, r) => sum + BigInt(String(JSON.parse(r.data).payout ?? 0)), 0n);
    const submissions = (this.sql.prepare("SELECT COUNT(*) AS n FROM submissions").get() as { n: number }).n;
    return {
      bounties: counts.bounties,
      open: counts.open ?? 0,
      settled: counts.settled ?? 0,
      paidOut: paidOut.toString(),
      submissions,
    };
  }
}

function bountyFromRow(r: Row): BountyRow {
  const nullableNumber = (v: SQLInputValue | undefined) => (v === null || v === undefined ? null : Number(v));
  return {
    id: Number(r.id),
    owner: String(r.owner),
    reward: String(r.reward),
    entryFee: String(r.entry_fee),
    targetScore: Number(r.target_score),
    maxRegression: Number(r.max_regression),
    testHash: String(r.test_hash),
    modelUri: String(r.model_uri),
    specUri: String(r.spec_uri),
    minLevel: Number(r.min_level),
    deadline: Number(r.deadline),
    ownerPubkey: String(r.owner_pubkey),
    createdAt: Number(r.created_at),
    status: String(r.status) as ChainBounty["status"],
    entryCount: Number(r.entry_count),
    submissionCount: Number(r.submission_count),
    scoredCount: Number(r.scored_count),
    leader: nullableNumber(r.leader),
    leaderScore: Number(r.leader_score),
    winner: nullableNumber(r.winner),
    ownerKey: r.owner_key === null ? null : String(r.owner_key),
    spec: r.spec === null ? null : (JSON.parse(String(r.spec)) as Record<string, unknown>),
    specError: r.spec_error === null ? null : String(r.spec_error),
    title: r.title === null ? null : String(r.title),
    task: r.task === null ? null : String(r.task),
  };
}

function submissionFromRow(r: Row): ChainSubmission {
  return {
    bountyId: Number(r.bounty_id),
    id: Number(r.id),
    agent: String(r.agent),
    fixHash: String(r.fix_hash),
    blobUri: String(r.blob_uri),
    sealedKey: String(r.sealed_key),
    submittedAt: Number(r.submitted_at),
    score: r.score === null ? null : Number(r.score),
    regression: r.regression === null ? null : Number(r.regression),
    clean: r.clean === 1,
    eligible: r.eligible === 1,
  };
}

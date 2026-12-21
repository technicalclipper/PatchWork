/**
 * Read-only access to the bounty contract over Soroban RPC.
 *
 * Reads are simulated transactions, so they cost nothing and need no key.
 * Values are converted from contract types into plain JSON-friendly objects:
 * token amounts and ledger times become decimal strings / numbers, byte
 * fields become hex.
 */
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";

export const CONTRACT_ERRORS: Record<number, string> = {
  1: "BountyNotFound", 2: "InvalidReward", 3: "InvalidEntryFee", 4: "InvalidTargetScore",
  5: "InvalidMaxRegression", 6: "InvalidDeadline", 7: "InvalidUri", 8: "BountyClosed",
  9: "AlreadyEntered", 10: "NotEntered", 11: "LevelTooLow", 12: "TooManySubmissions",
  13: "SubmissionNotFound", 14: "InvalidScore", 15: "AlreadyScored", 16: "DeadlineNotReached",
  17: "UnscoredSubmissions", 18: "MissingOwnerKey", 19: "BountyNotOpen", 20: "RefundTooEarly",
  21: "BountyNotFinished", 22: "NotAuthorized", 23: "AlreadyRevealed", 24: "BountyFull",
  25: "InvalidSubmission",
};

export class ContractError extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`contract error #${code} ${CONTRACT_ERRORS[code] ?? "Unknown"}`);
    this.name = "ContractError";
    this.code = code;
  }
}

export type ChainStatus = "Open" | "Scoring" | "Settled" | "Refunded";

export interface ChainBounty {
  id: number;
  owner: string;
  reward: string;
  entryFee: string;
  targetScore: number;
  maxRegression: number;
  testHash: string;
  modelUri: string;
  specUri: string;
  minLevel: number;
  deadline: number;
  ownerPubkey: string;
  createdAt: number;
  /** As stored. `get_bounty` reports "Scoring" for open bounties past the deadline. */
  status: ChainStatus;
  entryCount: number;
  submissionCount: number;
  scoredCount: number;
  leader: number | null;
  leaderScore: number;
  winner: number | null;
  ownerKey: string | null;
}

export interface ChainSubmission {
  bountyId: number;
  id: number;
  agent: string;
  fixHash: string;
  blobUri: string;
  sealedKey: string;
  submittedAt: number;
  score: number | null;
  regression: number | null;
  clean: boolean;
  eligible: boolean;
}

export interface ChainReveal {
  testUri: string;
  salt: string;
  revealedAt: number;
}

export interface AgentStats {
  entries: number;
  submissions: number;
  scored: number;
  clean: number;
  wins: number;
  earned: string;
}

export interface ChainConfig {
  admin: string;
  evaluator: string;
  treasury: string;
  token: string;
}

export interface ContractEvent {
  /** RPC event id, unique and ordered (also the paging cursor). */
  id: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  /** First topic, e.g. "bounty_created". */
  type: string;
  bountyId: number;
  /** Second topic for most events: the agent (or the owner for created/refunded). */
  account: string | null;
  data: Record<string, unknown>;
}

export interface EventPage {
  events: ContractEvent[];
  cursor: string;
  latestLedger: number;
}

export interface LedgerInfo {
  sequence: number;
  closeTime: number;
}

/** Everything the indexer and the API need from the chain. Faked in tests. */
export interface ChainReader {
  bountyCount(): Promise<number>;
  getBounty(id: number): Promise<ChainBounty>;
  getSubmission(bountyId: number, id: number): Promise<ChainSubmission>;
  getReveal(bountyId: number): Promise<ChainReveal | null>;
  getAgentStats(agent: string): Promise<AgentStats>;
  agentLevel(agent: string): Promise<number>;
  getEntry(bountyId: number, agent: string): Promise<number | null>;
  getConfig(): Promise<ChainConfig>;
  latestLedger(): Promise<LedgerInfo>;
  /** Oldest ledger the RPC still has events for. */
  oldestLedger(): Promise<number>;
  events(from: { startLedger: number } | { cursor: string }, limit?: number): Promise<EventPage>;
}

// ---------------------------------------------------------------------------
// Conversions from scValToNative output
// ---------------------------------------------------------------------------

type Native = Record<string, unknown>;

export function hex(value: unknown): string {
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  throw new TypeError(`expected bytes, got ${typeof value}`);
}

function num(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  throw new TypeError(`expected a number, got ${typeof value}`);
}

function big(value: unknown): string {
  if (typeof value === "bigint" || typeof value === "number") return value.toString();
  throw new TypeError(`expected an integer, got ${typeof value}`);
}

function opt<T>(value: unknown, convert: (v: unknown) => T): T | null {
  return value === undefined || value === null ? null : convert(value);
}

/** Unit enum variants decode as ["Open"] (a vec holding the symbol). */
function variant(value: unknown): string {
  if (Array.isArray(value)) return String(value[0]);
  return String(value);
}

export function toBounty(v: Native): ChainBounty {
  return {
    id: num(v.id),
    owner: String(v.owner),
    reward: big(v.reward),
    entryFee: big(v.entry_fee),
    targetScore: num(v.target_score),
    maxRegression: num(v.max_regression),
    testHash: hex(v.test_hash),
    modelUri: String(v.model_uri),
    specUri: String(v.spec_uri),
    minLevel: num(v.min_level),
    deadline: num(v.deadline),
    ownerPubkey: hex(v.owner_pubkey),
    createdAt: num(v.created_at),
    status: variant(v.status) as ChainStatus,
    entryCount: num(v.entry_count),
    submissionCount: num(v.submission_count),
    scoredCount: num(v.scored_count),
    leader: opt(v.leader, num),
    leaderScore: num(v.leader_score),
    winner: opt(v.winner, num),
    ownerKey: opt(v.owner_key, hex),
  };
}

export function toSubmission(v: Native): ChainSubmission {
  return {
    bountyId: num(v.bounty_id),
    id: num(v.id),
    agent: String(v.agent),
    fixHash: hex(v.fix_hash),
    blobUri: String(v.blob_uri),
    sealedKey: hex(v.sealed_key),
    submittedAt: num(v.submitted_at),
    score: opt(v.score, num),
    regression: opt(v.regression, num),
    clean: Boolean(v.clean),
    eligible: Boolean(v.eligible),
  };
}

/** Event data with bigints as strings and bytes as hex, ready for JSON. */
export function plain(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

export function decodeEvent(raw: {
  id: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  topic: xdr.ScVal[];
  value: xdr.ScVal;
}): ContractEvent {
  const [name, ...rest] = raw.topic.map((t) => scValToNative(t) as unknown);
  const data = plain(scValToNative(raw.value)) as Record<string, unknown>;
  return {
    id: raw.id,
    ledger: raw.ledger,
    closedAt: raw.ledgerClosedAt,
    txHash: raw.txHash,
    type: String(name),
    bountyId: num(rest[0]),
    account: rest[1] === undefined ? null : String(rest[1]),
    data: data ?? {},
  };
}

/** Pulls `Error(Contract, #N)` out of a simulation error. */
export function contractErrorCode(message: string): number | null {
  const match = /Error\(Contract, #(\d+)\)/.exec(message);
  return match ? Number(match[1]) : null;
}

// ---------------------------------------------------------------------------
// RPC implementation
// ---------------------------------------------------------------------------

export class RpcChain implements ChainReader {
  readonly server: rpc.Server;
  readonly contractId: string;
  readonly networkPassphrase: string;
  private readonly contract: Contract;
  private readonly readSource: string;

  constructor(rpcUrl: string, networkPassphrase: string, contractId: string, readSource: string) {
    this.server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
    this.contractId = contractId;
    this.contract = new Contract(contractId);
    this.networkPassphrase = networkPassphrase;
    this.readSource = readSource;
  }

  operation(method: string, ...args: xdr.ScVal[]): xdr.Operation {
    return this.contract.call(method, ...args);
  }

  /** Simulates a call as `source`; throws ContractError for contract failures. */
  async simulate(source: string, method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(source, "0"), {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.operation(method, ...args))
      .setTimeout(0)
      .build();
    const sim = await withRetry(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) {
      const code = contractErrorCode(sim.error);
      if (code !== null) throw new ContractError(code);
      throw new Error(`${method} failed: ${sim.error}`);
    }
    if (!sim.result) throw new Error(`${method} returned nothing`);
    return scValToNative(sim.result.retval);
  }

  private read(method: string, ...args: xdr.ScVal[]): Promise<unknown> {
    return this.simulate(this.readSource, method, ...args);
  }

  async bountyCount(): Promise<number> {
    return num(await this.read("bounty_count"));
  }

  async getBounty(id: number): Promise<ChainBounty> {
    return toBounty((await this.read("get_bounty", u64(id))) as Native);
  }

  async getSubmission(bountyId: number, id: number): Promise<ChainSubmission> {
    return toSubmission((await this.read("get_submission", u64(bountyId), u32(id))) as Native);
  }

  async getReveal(bountyId: number): Promise<ChainReveal | null> {
    const v = (await this.read("get_reveal", u64(bountyId))) as Native | null | undefined;
    if (!v) return null;
    return { testUri: String(v.test_uri), salt: hex(v.salt), revealedAt: num(v.revealed_at) };
  }

  async getAgentStats(agent: string): Promise<AgentStats> {
    const v = (await this.read("get_agent_stats", addr(agent))) as Native;
    return {
      entries: num(v.entries),
      submissions: num(v.submissions),
      scored: num(v.scored),
      clean: num(v.clean),
      wins: num(v.wins),
      earned: big(v.earned),
    };
  }

  async agentLevel(agent: string): Promise<number> {
    return num(await this.read("agent_level", addr(agent)));
  }

  async getEntry(bountyId: number, agent: string): Promise<number | null> {
    return opt(await this.read("get_entry", u64(bountyId), addr(agent)), num);
  }

  async getConfig(): Promise<ChainConfig> {
    const v = (await this.read("get_config")) as Native;
    return {
      admin: String(v.admin),
      evaluator: String(v.evaluator),
      treasury: String(v.treasury),
      token: String(v.token),
    };
  }

  async latestLedger(): Promise<LedgerInfo> {
    const latest = await this.server.getLatestLedger();
    let closeTime = Number((latest as { closeTime?: string | number }).closeTime ?? 0);
    if (!closeTime) {
      const page = await this.server.getLedgers({ startLedger: latest.sequence, pagination: { limit: 1 } });
      closeTime = Number(page.ledgers[0]?.ledgerCloseTime ?? 0);
    }
    return { sequence: latest.sequence, closeTime };
  }

  async oldestLedger(): Promise<number> {
    const latest = await this.server.getLatestLedger();
    const page = await this.server.getLedgers({ startLedger: latest.sequence, pagination: { limit: 1 } });
    return page.oldestLedger;
  }

  async events(from: { startLedger: number } | { cursor: string }, limit = 200): Promise<EventPage> {
    const filters = [{ type: "contract" as const, contractIds: [this.contractId] }];
    const response =
      "cursor" in from
        ? await this.server.getEvents({ cursor: from.cursor, filters, limit })
        : await this.server.getEvents({ startLedger: from.startLedger, filters, limit });
    return {
      events: response.events.filter((e) => e.inSuccessfulContractCall !== false).map(decodeEvent),
      cursor: response.cursor,
      latestLedger: response.latestLedger,
    };
  }
}

// ---------------------------------------------------------------------------
// Writes, signed by the evaluator
// ---------------------------------------------------------------------------

/** The evaluator's contract calls the API makes (paid x402 entries). */
export interface ChainWriter {
  readonly address: string;
  /** Throws ContractError if `register_entry` would fail now. */
  checkRegisterEntry(bountyId: number, agent: string): Promise<void>;
  /** Returns the transaction hash. */
  registerEntry(bountyId: number, agent: string): Promise<string>;
}

/** How long a signed transaction stays valid, in seconds of ledger time. */
export const TX_TIMEOUT = 120;

/**
 * Retries network failures and RPC server errors (5xx, including Cloudflare's
 * 52x), which the public testnet RPC returns now and then. Other errors are final.
 */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 4, delayMs = 1500): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= attempts || !isTransient(error)) throw error;
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
}

function isTransient(error: unknown): boolean {
  const e = error as { response?: { status?: number }; code?: string; name?: string; message?: string };
  if (e?.response?.status !== undefined) return e.response.status >= 500;
  // No response at all: connection reset, timeout, DNS.
  return e?.name === "TypeError" || e?.code !== undefined || /fetch failed|network|timeout|ECONN|socket/i.test(e?.message ?? "");
}

export class RpcWriter implements ChainWriter {
  readonly address: string;
  private readonly chain: RpcChain;
  private readonly keypair: Keypair;

  constructor(chain: RpcChain, keypair: Keypair) {
    this.chain = chain;
    this.keypair = keypair;
    this.address = keypair.publicKey();
  }

  async checkRegisterEntry(bountyId: number, agent: string): Promise<void> {
    await this.chain.simulate(this.address, "register_entry", u64(bountyId), addr(agent));
  }

  registerEntry(bountyId: number, agent: string): Promise<string> {
    return this.write("register_entry", u64(bountyId), addr(agent));
  }

  private async write(method: string, ...args: xdr.ScVal[]): Promise<string> {
    const { server, networkPassphrase } = this.chain;
    const [account, ledger] = await Promise.all([server.getAccount(this.address), this.chain.latestLedger()]);
    // Expiry from ledger time: the local clock may be off.
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase,
      timebounds: { minTime: 0, maxTime: ledger.closeTime + TX_TIMEOUT },
    })
      .addOperation(this.chain.operation(method, ...args))
      .build();
    let prepared;
    try {
      prepared = await server.prepareTransaction(tx);
    } catch (error) {
      const code = contractErrorCode(String((error as Error).message ?? error));
      if (code !== null) throw new ContractError(code);
      throw error;
    }
    prepared.sign(this.keypair);
    const sent = await server.sendTransaction(prepared);
    if (sent.status !== "PENDING") {
      throw new Error(`${method}: send returned ${sent.status} ${sent.errorResult?.result.type ?? ""}`);
    }
    const result = await server.pollTransaction(sent.hash, { attempts: 60 });
    if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`${method}: transaction ${sent.hash} ended ${result.status}`);
    }
    return sent.hash;
  }
}

function u64(value: number): xdr.ScVal {
  return nativeToScVal(BigInt(value), { type: "u64" });
}

function u32(value: number): xdr.ScVal {
  return nativeToScVal(value, { type: "u32" });
}

function addr(value: string): xdr.ScVal {
  return new Address(value).toScVal();
}

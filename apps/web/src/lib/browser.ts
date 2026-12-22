/**
 * What the browser does itself, with the connected wallet: upload the
 * bounty's files, get test tokens, add a trustline and create the bounty
 * on-chain. Server-rendered pages read through lib/api.ts instead.
 */
import { Asset, BASE_FEE, Contract, contract, FeeBumpTransaction, Horizon, Operation, rpc, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { sha256Hex } from "./seal.ts";
import { feeBump, prepareCall, type Prepared } from "./soroban.ts";
import type { AgentStats } from "./levels.ts";
import type { LiveRow } from "./runs.ts";
import type { Bounty, BountyDetail, ChainEvent, Entry, Reputation, Submission } from "./types.ts";

export const PUBLIC_API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787").replace(/\/$/, "");

export type SignTransaction = (xdr: string, opts?: { networkPassphrase?: string; address?: string }) => Promise<{ signedTxXdr: string; signerAddress?: string }>;
export type SignMessage = (message: string) => Promise<string>;

export interface PublicConfig {
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string | null;
  contractId: string;
  token: { contractId: string; decimals: number };
  evaluator: string;
  evaluatorSealKey: string;
  faucet: { enabled: boolean; asset?: string; code?: string; issuer?: string; amount?: string };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${PUBLIC_API_URL}${path}`, init);
  } catch {
    throw new Error(`can't reach the Patchwork API at ${PUBLIC_API_URL}`);
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(body.error ?? `${res.status} ${res.statusText}`), { status: res.status, body });
  return body;
}

export const getPublicConfig = () => api<PublicConfig>("/config");
export const getLedgerTime = async () => (await api<{ ledgerTime: number }>("/health")).ledgerTime;

/**
 * Wallets return SEP-53 signatures as base64 (Freighter), hex, or a
 * serialised Buffer. The API wants base64.
 */
export function normalizeSignature(sig: unknown): string {
  if (typeof sig === "string") {
    if (/^[0-9a-f]{128}$/i.test(sig)) return Buffer.from(sig, "hex").toString("base64");
    return sig;
  }
  if (sig && typeof sig === "object" && Array.isArray((sig as { data?: unknown }).data)) {
    return Buffer.from((sig as { data: number[] }).data).toString("base64");
  }
  if (sig instanceof Uint8Array) return Buffer.from(sig).toString("base64");
  throw new Error("the wallet returned a signature in an unknown format");
}

export function batchUploadMessage(files: { kind: string; sha256: string; size: number }[]): string {
  return `patchwork:uploads:${files.map((f) => `${f.kind}:${f.sha256}:${f.size}`).join(",")}`;
}

export type UploadKind = "spec" | "examples" | "test_set";

/** Uploads files under one wallet signature. Returns their patchwork:// URIs, in order. */
export async function uploadFiles(
  address: string,
  files: { kind: UploadKind; bytes: Uint8Array }[],
  signMessage: SignMessage,
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const described = await Promise.all(files.map(async (f) => ({ kind: f.kind, sha256: await sha256Hex(f.bytes), size: f.bytes.length })));
  // The same file twice (e.g. identical example sets) is uploaded once.
  const unique = described.filter((d, i) => described.findIndex((e) => e.kind === d.kind && e.sha256 === d.sha256) === i);
  const signature = normalizeSignature(await signMessage(batchUploadMessage(unique)));
  const { files: grants } = await api<{ files: { uri: string; exists: boolean; uploadUrl?: string }[] }>("/uploads/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, signature, files: unique }),
  });
  let done = 0;
  for (const [i, g] of grants.entries()) {
    if (!g.exists && g.uploadUrl) {
      const bytes = files[described.indexOf(unique[i]!)]!.bytes;
      const res = await fetch(g.uploadUrl, { method: "PUT", body: bytes as BodyInit });
      if (!res.ok) throw new Error(`upload of ${unique[i]!.kind} failed: ${res.status}`);
    }
    onProgress?.(++done, grants.length);
  }
  return described.map((d) => grants[unique.findIndex((u) => u.kind === d.kind && u.sha256 === d.sha256)]!.uri);
}

// ---- accounts and test tokens ---------------------------------------------

export interface AccountState {
  exists: boolean;
  xlm: string;
  trustsToken: boolean;
  /** Token units (7 decimals). */
  tokenUnits: bigint;
}

function tokenAsset(cfg: PublicConfig): Asset | null {
  return cfg.faucet.code && cfg.faucet.issuer ? new Asset(cfg.faucet.code, cfg.faucet.issuer) : null;
}

export async function accountState(cfg: PublicConfig, address: string): Promise<AccountState> {
  const horizon = new Horizon.Server(cfg.horizonUrl ?? "https://horizon-testnet.stellar.org");
  let account: Horizon.AccountResponse;
  try {
    account = await horizon.loadAccount(address);
  } catch (e) {
    if ((e as { response?: { status?: number } }).response?.status === 404) return { exists: false, xlm: "0", trustsToken: false, tokenUnits: 0n };
    throw e;
  }
  const asset = tokenAsset(cfg);
  const native = account.balances.find((b) => b.asset_type === "native");
  const token = asset
    ? account.balances.find((b) => "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer())
    : undefined;
  return {
    exists: true,
    xlm: native?.balance ?? "0",
    trustsToken: Boolean(token),
    tokenUnits: token ? BigInt(token.balance.replace(".", "")) : 0n,
  };
}

/** Testnet only: funds a new account with XLM. */
export async function friendbot(address: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!res.ok && res.status !== 400) throw new Error("Friendbot could not fund the account");
}

/** Adds a trustline to the bounty token, signed by the wallet. */
export async function addTrustline(cfg: PublicConfig, address: string, sign: SignTransaction): Promise<string> {
  const asset = tokenAsset(cfg);
  if (!asset) throw new Error("this API does not say which token to trust");
  const horizon = new Horizon.Server(cfg.horizonUrl ?? "https://horizon-testnet.stellar.org");
  const account = await horizon.loadAccount(address);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: cfg.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(120)
    .build();
  const { signedTxXdr } = await sign(tx.toXDR(), { networkPassphrase: cfg.networkPassphrase, address });
  const res = await horizon.submitTransaction(TransactionBuilder.fromXDR(signedTxXdr, cfg.networkPassphrase));
  return res.hash;
}

export async function requestFaucet(address: string): Promise<{ tx: string; amount: string }> {
  return api("/faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
}

// ---- the bounty -----------------------------------------------------------

export interface BountyParams {
  reward: bigint;
  entryFee: bigint;
  targetScore: number;
  maxRegression: number;
  testHash: string;
  modelUri: string;
  specUri: string;
  minLevel: number;
  deadline: bigint;
  ownerPubkey: string;
}

/**
 * Calls create_bounty as the owner: the contract takes the reward from the
 * owner's balance in the same transaction. The wallet signs it; when storage
 * rent pushes the fee past what one transaction can carry (about 429 XLM),
 * the wallet signs twice: the call, then the fee bump that pays for it.
 * Returns the new bounty's id and the transaction hash.
 */
export async function createBounty(cfg: PublicConfig, owner: string, p: BountyParams, sign: SignTransaction): Promise<{ id: number; tx: string }> {
  const client = await contract.Client.from({ contractId: cfg.contractId, networkPassphrase: cfg.networkPassphrase, rpcUrl: cfg.rpcUrl });
  const args = client.spec.funcArgsToScVals("create_bounty", {
    owner,
    params: {
      reward: p.reward,
      entry_fee: p.entryFee,
      target_score: p.targetScore,
      max_regression: p.maxRegression,
      test_hash: Buffer.from(p.testHash, "hex"),
      model_uri: p.modelUri,
      spec_uri: p.specUri,
      min_level: p.minLevel,
      deadline: p.deadline,
      owner_pubkey: Buffer.from(p.ownerPubkey, "hex"),
    },
  });
  const server = new rpc.Server(cfg.rpcUrl);
  const [account, now] = await Promise.all([server.getAccount(owner), getLedgerTime()]);
  let prepared: Prepared;
  try {
    prepared = await prepareCall(server, account, new Contract(cfg.contractId).call("create_bounty", ...args), {
      networkPassphrase: cfg.networkPassphrase,
      maxTime: now + 300,
    });
  } catch (e) {
    throw explainSimulation(e);
  }
  const signed = async (xdrText: string) =>
    TransactionBuilder.fromXDR((await sign(xdrText, { networkPassphrase: cfg.networkPassphrase, address: owner })).signedTxXdr, cfg.networkPassphrase);
  let tx: Transaction | FeeBumpTransaction;
  if (prepared.kind === "plain") {
    tx = await signed(prepared.tx.toXDR());
  } else {
    const inner = (await signed(prepared.inner.toXDR())) as Transaction;
    tx = await signed(feeBump(inner, owner, prepared.inclusionFee, cfg.networkPassphrase).toXDR());
  }
  const sent = await server.sendTransaction(tx);
  if (sent.status !== "PENDING") throw new Error(`The network refused the transaction (${sent.status}${sent.errorResult ? `: ${sent.errorResult.result.type}` : ""}).`);
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Transaction ${sent.hash} ended ${result.status}.`);
  const value = client.spec.funcResToNative("create_bounty", result.returnValue!) as unknown;
  // Result<u64, Error>: the value or an Ok/Err wrapper.
  const id = value && typeof value === "object" && "unwrap" in value ? (value as { unwrap(): unknown }).unwrap() : value;
  return { id: Number(id), tx: sent.hash };
}

/** Turns simulation failures into something an owner can act on. */
export function explainSimulation(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  if (/balance is not sufficient|insufficient/i.test(msg)) return new Error("Your token balance is below the reward.");
  return e instanceof Error ? e : new Error(msg);
}

// ---- owner pages (read in the browser: they depend on the wallet) --------

export async function listOwnerBounties(owner: string): Promise<{ items: Bounty[]; now: number }> {
  return api(`/bounties?owner=${encodeURIComponent(owner)}&status=all&sort=newest&limit=100`);
}

export async function ownerMoneyEvents(owner: string): Promise<ChainEvent[]> {
  const { items } = await api<{ items: ChainEvent[] }>(`/activity?owner=${encodeURIComponent(owner)}&types=bounty_created,settled,refunded&limit=200`);
  return items;
}

export async function getBountyDetail(id: number): Promise<BountyDetail> {
  return api(`/bounties/${id}`);
}

// ---- trainer pages ----------------------------------------------------------

export interface AgentProfile {
  address: string;
  online: boolean;
  level: number;
  stats: AgentStats;
  reputation: Reputation;
  submissions: Submission[];
  entries: Entry[];
}



export const getAgent = (address: string) => api<AgentProfile>(`/agents/${encodeURIComponent(address)}`);

/** The agent's stored console events, oldest first (the latest `limit`). */
export async function agentEvents(address: string, q: { run?: string; limit?: number } = {}): Promise<LiveRow[]> {
  const params = new URLSearchParams({ limit: String(q.limit ?? 1000) });
  if (q.run) params.set("run", q.run);
  const { items } = await api<{ items: LiveRow[] }>(`/agents/${encodeURIComponent(address)}/live?${params}`);
  return items;
}

export async function allBounties(): Promise<{ items: Bounty[]; now: number }> {
  return api(`/bounties?status=all&sort=newest&limit=100`);
}

/** The relay's WebSocket URL for watching an agent. */
export function liveWatchUrl(address: string): string {
  return `${PUBLIC_API_URL.replace(/^http/, "ws")}/live/${address}`;
}

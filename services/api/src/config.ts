/**
 * Settings, read from the environment and the repo's .env file.
 * Every value has a testnet default so `npm run api` works on a fresh clone.
 */
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root (services/api/src -> ../../..). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export interface Settings {
  rpcUrl: string;
  horizonUrl: string;
  networkPassphrase: string;
  /** CAIP-2 network id for x402 payments: "stellar:testnet" or "stellar:pubnet". */
  x402Network: string;
  /**
   * Most the facilitator pays to submit one entry payment, in stroops of XLM
   * (resource fee plus inclusion fee). Default 0.1 XLM: the x402 default of
   * 0.005 XLM is below what a token transfer costs on testnet at times.
   */
  x402MaxFeeStroops: number;
  /** Evaluator secret (S... or a Stellar CLI identity name). Enables paid entry. */
  evaluatorSecret: string;
  contractId: string;
  /** Any funded account; only used as the source of read-only simulations. */
  readSource: string;
  /** X25519 key agents seal fix keys to (hex), shown by GET /config. */
  evaluatorSealKey: string;
  port: number;
  publicUrl: string;
  webOrigin: string;
  dbPath: string;
  storageDir: string;
  /** HMAC key for upload tokens. Random per process when not set. */
  uploadSecret: Buffer;
  pollMs: number;
  /** Testnet faucet issuer (S... or a CLI identity such as pw-usdc-issuer). Empty: no faucet. */
  faucetSecret: string;
  /** CODE:ISSUER of the token the faucet sends. */
  faucetAsset: string;
  /** Whole tokens per claim. */
  faucetAmount: string;
}

interface Deployment {
  rpcUrl?: string;
  networkPassphrase?: string;
  contracts?: { bounty?: { id?: string }; token?: { asset?: string } };
  accounts?: { evaluator?: string };
  evaluatorSealKey?: { x25519PublicKey?: string };
}

function readDeployment(network: string): Deployment {
  const path = resolve(ROOT, "deployments", `${network}.json`);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Deployment) : {};
}

/** Turns `file:./x`, `./x` or an absolute path into an absolute path under the repo. */
function repoPath(value: string): string {
  const path = value.replace(/^file:/, "");
  return isAbsolute(path) ? path : resolve(ROOT, path);
}

export function loadEnvFile(path = resolve(ROOT, ".env")): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const deployment = readDeployment(env.STELLAR_NETWORK ?? "testnet");
  const contractId = env.BOUNTY_CONTRACT_ID ?? deployment.contracts?.bounty?.id;
  if (!contractId) throw new Error("BOUNTY_CONTRACT_ID is not set");
  const port = Number(env.API_PORT || new URL(env.API_URL ?? "http://localhost:8787").port || 8787);
  const secret = env.API_UPLOAD_SECRET;
  const network = env.STELLAR_NETWORK ?? "testnet";
  return {
    rpcUrl: env.STELLAR_RPC_URL ?? deployment.rpcUrl ?? "https://soroban-testnet.stellar.org",
    horizonUrl: env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org",
    x402Network: network === "mainnet" || network === "pubnet" ? "stellar:pubnet" : `stellar:${network}`,
    x402MaxFeeStroops: Number(env.X402_MAX_FEE_STROOPS || 1_000_000),
    evaluatorSecret: env.EVALUATOR_SECRET ?? "",
    networkPassphrase:
      env.STELLAR_NETWORK_PASSPHRASE ?? deployment.networkPassphrase ?? "Test SDF Network ; September 2015",
    contractId,
    readSource: env.EVALUATOR_ADDRESS ?? deployment.accounts?.evaluator ?? "",
    evaluatorSealKey: env.EVALUATOR_X25519_PUBLIC ?? deployment.evaluatorSealKey?.x25519PublicKey ?? "",
    port,
    publicUrl: (env.API_URL ?? `http://localhost:${port}`).replace(/\/$/, ""),
    webOrigin: env.WEB_URL ?? "http://localhost:3000",
    dbPath: repoPath(env.DATABASE_URL ?? "./.data/patchwork.sqlite"),
    storageDir: repoPath(env.STORAGE_DIR ?? "./.data/storage"),
    uploadSecret: secret ? Buffer.from(secret, "utf8") : randomBytes(32),
    pollMs: Number(env.INDEXER_POLL_MS ?? 5000),
    faucetSecret: env.FAUCET_SECRET ?? "",
    faucetAsset: env.FAUCET_ASSET ?? deployment.contracts?.token?.asset ?? "",
    faucetAmount: env.FAUCET_AMOUNT ?? "1000",
  };
}

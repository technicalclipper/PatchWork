/**
 * A read-only copy of the API, for hosting the web app where no long-running
 * server is allowed (a Vercel function): the same routes and code, over a
 * snapshot of the database and the public files.
 *
 *   exportSnapshot()   writes OUT/patchwork.sqlite, OUT/storage/ (public files
 *                      only) and OUT/settings.json from a running setup
 *   snapshotHandler()  answers GET requests from such a folder; anything that
 *                      would change state (posting, entering, uploads, the
 *                      faucet) gets a 503 that says how to run it live
 *
 * Contract reads the routes make (agent stats, levels, config) still go to the
 * Soroban RPC, so those stay live. The indexer never runs: the bounty list is
 * the one in the snapshot.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { RpcChain } from "./chain.ts";
import type { Settings } from "./config.ts";
import { Db } from "./db.ts";
import { Indexer } from "./indexer.ts";
import { storageFetcher } from "./specs.ts";
import { KINDS, Storage } from "./storage.ts";

export interface SnapshotSettings {
  takenAt: string;
  contractId: string;
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  evaluatorSealKey: string;
  x402Network: string;
  readSource: string;
}

export const READ_ONLY_MESSAGE =
  "This is a read-only snapshot of Patchwork on Stellar testnet. To post a bounty, enter one or watch an agent live, " +
  "run it yourself with one command: npm run demo (https://github.com/technicalclipper/PatchWork).";

/** Public storage folders worth shipping. Sealed fixes are left out: only their owners can open them, and they are large. */
const SHIPPED = ["demo", "reports", ...Object.values(KINDS).filter((k) => k.public && k.dir !== "fixes").map((k) => k.dir)];

export function exportSnapshot(settings: Settings, out: string): SnapshotSettings {
  mkdirSync(out, { recursive: true });
  const dbFile = join(out, "patchwork.sqlite");
  rmSync(dbFile, { force: true });
  const db = new Db(settings.dbPath);
  db.sql.exec(`VACUUM INTO '${dbFile.replaceAll("'", "''")}'`);
  db.close();
  rmSync(join(out, "storage"), { recursive: true, force: true });
  for (const dir of SHIPPED) {
    const from = join(settings.storageDir, dir);
    if (existsSync(from)) cpSync(from, join(out, "storage", dir), { recursive: true });
  }
  const snapshot: SnapshotSettings = {
    takenAt: new Date().toISOString(),
    contractId: settings.contractId,
    networkPassphrase: settings.networkPassphrase,
    rpcUrl: settings.rpcUrl,
    horizonUrl: settings.horizonUrl,
    evaluatorSealKey: settings.evaluatorSealKey,
    x402Network: settings.x402Network,
    readSource: settings.readSource,
  };
  writeFileSync(join(out, "settings.json"), `${JSON.stringify(snapshot, null, 2)}\n`);
  return snapshot;
}

type Fetch = (req: Request) => Response | Promise<Response>;
let loaded: Fetch | undefined;

function load(dir: string, publicUrl: string, webOrigin: string): Fetch {
  if (loaded) return loaded;
  const s = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as SnapshotSettings;
  // The function's own folder is read-only; SQLite wants to write (WAL), so it works on a copy.
  const dbFile = join(tmpdir(), "patchwork-snapshot.sqlite");
  if (!existsSync(dbFile)) copyFileSync(join(dir, "patchwork.sqlite"), dbFile);
  const db = new Db(dbFile);
  const chain = new RpcChain(s.rpcUrl, s.networkPassphrase, s.contractId, s.readSource);
  const storage = new Storage(join(dir, "storage"), Buffer.alloc(32));
  const indexer = new Indexer(chain, db, storageFetcher(storage), { log: () => {} });
  const app = createApp({
    db,
    chain,
    indexer,
    storage,
    settings: { ...s, publicUrl, webOrigin },
  });
  loaded = app.fetch;
  return loaded;
}

/** A fetch handler for requests under `prefix` (e.g. /api/bounties/17 → /bounties/17). */
export function snapshotHandler(dir: string, prefix = "/api"): (req: Request) => Promise<Response> {
  return async (req) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      return Response.json({ error: READ_ONLY_MESSAGE }, { status: 503 });
    }
    const url = new URL(req.url);
    const fetch = load(dir, `${url.origin}${prefix}`, url.origin);
    url.pathname = url.pathname.slice(prefix.length) || "/";
    return fetch(new Request(url, req));
  };
}

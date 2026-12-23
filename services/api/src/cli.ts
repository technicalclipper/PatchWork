#!/usr/bin/env node
/**
 * patchwork-api
 *
 *   serve                       run the HTTP API, the event indexer and the live relay (default)
 *   sync                        copy contract state and events into the database once, then exit
 *   seed-demo                   put the demo bounty's spec and public examples into storage
 *   enter <bounty> [--as id]    pay a bounty's entry fee over x402 as an agent (default pw-agent)
 *   live-demo [--as id] [--interval ms]  publish a few sample console events as an agent
 *   snapshot [dir]              export a read-only snapshot for hosting (default apps/web/snapshot)
 */
import { copyFileSync, mkdirSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { x402Facilitator } from "@x402/core/facilitator";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/facilitator";
import { createApp } from "./app.ts";
import { resolveKeypair } from "./auth.ts";
import { RpcChain, RpcWriter } from "./chain.ts";
import { enterBounty, openLive } from "./client.ts";
import { loadEnvFile, loadSettings, ROOT, type Settings } from "./config.ts";
import { Db } from "./db.ts";
import { EntryGate } from "./entry.ts";
import { Faucet } from "./faucet.ts";
import { Horizon } from "@stellar/stellar-sdk";
import { describeError, Indexer } from "./indexer.ts";
import { attachLive, LiveHub } from "./live.ts";
import { storageFetcher } from "./specs.ts";
import { exportSnapshot } from "./snapshot.ts";
import { Storage } from "./storage.ts";

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

function build(settings: Settings, hub?: () => LiveHub) {
  if (!settings.readSource) throw new Error("EVALUATOR_ADDRESS is not set (any funded account works for reads)");
  const db = new Db(settings.dbPath);
  const chain = new RpcChain(settings.rpcUrl, settings.networkPassphrase, settings.contractId, settings.readSource);
  const storage = new Storage(settings.storageDir, settings.uploadSecret);
  const indexer = new Indexer(chain, db, storageFetcher(storage), {
    pollMs: settings.pollMs,
    log,
    onEvents: (events) => hub?.().publishChain(events),
  });
  return { db, chain, storage, indexer };
}

/** x402 settlement transactions take their expiry from the local clock. */
async function warnOnClockDrift(chain: RpcChain): Promise<void> {
  const { closeTime } = await chain.latestLedger();
  const drift = Math.round(Date.now() / 1000 - closeTime);
  if (Math.abs(drift) > 60) {
    log(
      `WARNING: this computer's clock is ${Math.abs(drift)}s ${drift < 0 ? "behind" : "ahead of"} the network. ` +
        "x402 payments will be rejected as expired until the clock is synced.",
    );
  }
}

async function buildEntryGate(settings: Settings, chain: RpcChain, db: Db, indexer: Indexer): Promise<EntryGate | undefined> {
  if (!settings.evaluatorSecret) {
    log("EVALUATOR_SECRET not set: paid entry (POST /bounties/:id/enter) is off");
    return undefined;
  }
  const keypair = await resolveKeypair(settings.evaluatorSecret);
  const network = settings.x402Network as `${string}:${string}`;
  // The API is its own x402 facilitator: the evaluator account submits the
  // payment and pays its fee, then registers the entry.
  const facilitator = new x402Facilitator().register(
    network,
    new ExactStellarScheme([createEd25519Signer(keypair.secret(), network)], {
      rpcConfig: { url: settings.rpcUrl, horizonUrl: settings.horizonUrl },
      maxTransactionFeeStroops: settings.x402MaxFeeStroops,
    }),
  );
  log(`paid entry on: x402 ${network}, facilitator ${keypair.publicKey()}, fee cap ${settings.x402MaxFeeStroops / 1e7} XLM`);
  return new EntryGate({
    chain,
    writer: new RpcWriter(chain, keypair),
    facilitator,
    network,
    now: () => indexer.ledgerTime(),
    record: (payment) => db.recordPayment(payment),
    log,
  });
}

async function buildFaucet(settings: Settings): Promise<Faucet | undefined> {
  if (!settings.faucetSecret) return undefined;
  try {
    const faucet = new Faucet({
      issuer: await resolveKeypair(settings.faucetSecret),
      asset: settings.faucetAsset,
      amount: settings.faucetAmount,
      networkPassphrase: settings.networkPassphrase,
      horizon: new Horizon.Server(settings.horizonUrl),
    });
    log(`testnet faucet on: ${settings.faucetAmount} ${faucet.info().code} per address per day`);
    return faucet;
  } catch (error) {
    log(`faucet off: ${describeError(error)}`);
    return undefined;
  }
}

async function runServe(settings: Settings): Promise<void> {
  let hub: LiveHub | undefined;
  const deps = build(settings, () => hub!);
  hub = new LiveHub(deps.db);
  await warnOnClockDrift(deps.chain).catch((error: unknown) => log(`could not read ledger time: ${describeError(error)}`));
  const entry = await buildEntryGate(settings, deps.chain, deps.db, deps.indexer);
  const faucet = await buildFaucet(settings);
  const app = createApp({ ...deps, entry, faucet, live: hub, settings });
  const controller = new AbortController();
  const indexing = deps.indexer.run(controller.signal);
  const server = serve({ fetch: app.fetch, port: settings.port }, (info) => {
    log(`api listening on http://localhost:${info.port} (contract ${settings.contractId})`);
  }) as Server;
  const closeLive = attachLive(server, hub, log);
  const stop = () => {
    log("shutting down");
    controller.abort();
    closeLive();
    server.close();
    void indexing.finally(() => deps.db.close());
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function runSync(settings: Settings): Promise<void> {
  const { db, indexer } = build(settings);
  try {
    await indexer.updateLedger();
    const refreshed = await indexer.syncState();
    const events = await indexer.pollEvents();
    const stats = db.stats(indexer.ledgerTime());
    log(`refreshed ${refreshed} bounties, stored ${events.length} new events`);
    log(`bounties=${stats.bounties} open=${stats.open} settled=${stats.settled} submissions=${stats.submissions}`);
  } finally {
    db.close();
  }
}

/** The demo bounties point at patchwork://demo/bounty/...: copy the public files in. */
function runSeedDemo(settings: Settings): void {
  // Everything an agent needs; the hidden test set stays with the owner and evaluator.
  for (const name of ["spec.json", "public_examples.jsonl", "train_pool.jsonl", "regression.jsonl"]) {
    const target = join(settings.storageDir, "demo", "bounty", name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(resolve(ROOT, "demo", "bounty", name), target);
    log(`seeded patchwork://demo/bounty/${name}`);
  }
}

async function runEnter(settings: Settings, args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { as: { type: "string", default: "pw-agent" }, "max-fee": { type: "string", default: "10000000" } },
  });
  const bountyId = Number(positionals[0]);
  if (!Number.isInteger(bountyId) || bountyId < 1) throw new Error("usage: patchwork-api enter <bounty id> [--as identity] [--max-fee units]");
  const keypair = await resolveKeypair(values.as);
  log(`entering bounty #${bountyId} as ${keypair.publicKey()}`);
  const outcome = await enterBounty({
    apiUrl: settings.publicUrl,
    bountyId,
    keypair,
    network: settings.x402Network,
    rpcUrl: settings.rpcUrl,
    maxFee: BigInt(values["max-fee"]),
  });
  console.log(JSON.stringify({ status: outcome.status, settlement: outcome.settlement, ...outcome.body }, null, 2));
  if (outcome.status !== 200) process.exitCode = 1;
}

async function runLiveDemo(settings: Settings, args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { as: { type: "string", default: "pw-agent" }, interval: { type: "string", default: "300" } } });
  const interval = Math.max(0, Number(values.interval) || 0);
  const keypair = await resolveKeypair(values.as);
  const ws = await openLive(settings.publicUrl, keypair);
  const run = `r_${Date.now().toString(36)}`;
  const events = [
    { type: "think", run, msg: "Sample run: checking the live console relay." },
    { type: "act", run, msg: "Loaded 40 public examples" },
    ...[0.25, 0.5, 0.75, 1].map((progress, i) => ({ type: "train", run, epoch: 1, of: 1, progress, loss: [0.9, 0.75, 0.6, 0.45][i] })),
    { type: "eval", run, set: "public", score: 8250, target: 8000 },
  ];
  for (const event of events) {
    ws.send(JSON.stringify(event));
    await new Promise((r) => setTimeout(r, interval));
  }
  ws.close();
  log(`published ${events.length} events as ${keypair.publicKey()} (run ${run})`);
}

async function main(): Promise<void> {
  loadEnvFile();
  const settings = loadSettings();
  const [command = "serve", ...rest] = process.argv.slice(2);
  switch (command) {
    case "serve":
      return runServe(settings);
    case "sync":
      return runSync(settings);
    case "seed-demo":
      return runSeedDemo(settings);
    case "enter":
      return runEnter(settings, rest);
    case "live-demo":
      return runLiveDemo(settings, rest);
    case "snapshot": {
      const out = resolve(rest[0] ?? join(ROOT, "apps", "web", "snapshot"));
      const s = exportSnapshot(settings, out);
      log(`snapshot of ${s.contractId} written to ${out}`);
      return;
    }
    default:
      console.error(`unknown command: ${command}\nusage: patchwork-api [serve|sync|seed-demo|enter|live-demo|snapshot]`);
      process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});

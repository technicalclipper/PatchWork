#!/usr/bin/env node
/**
 * patchwork-api
 *
 *   serve       run the HTTP API and the event indexer (default)
 *   sync        copy contract state and events into the database once, then exit
 *   seed-demo   put the demo bounty's spec and public examples into storage
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { RpcChain } from "./chain.ts";
import { loadEnvFile, loadSettings, ROOT, type Settings } from "./config.ts";
import { Db } from "./db.ts";
import { Indexer } from "./indexer.ts";
import { storageFetcher } from "./specs.ts";
import { Storage } from "./storage.ts";

function log(message: string): void {
  console.log(`${new Date().toISOString()} ${message}`);
}

function build(settings: Settings) {
  if (!settings.readSource) throw new Error("EVALUATOR_ADDRESS is not set (any funded account works for reads)");
  const db = new Db(settings.dbPath);
  const chain = new RpcChain(settings.rpcUrl, settings.networkPassphrase, settings.contractId, settings.readSource);
  const storage = new Storage(settings.storageDir, settings.uploadSecret);
  const indexer = new Indexer(chain, db, storageFetcher(storage), { pollMs: settings.pollMs, log });
  return { db, chain, storage, indexer };
}

async function runServe(settings: Settings): Promise<void> {
  const deps = build(settings);
  const app = createApp({ ...deps, settings });
  const controller = new AbortController();
  const indexing = deps.indexer.run(controller.signal);
  const server = serve({ fetch: app.fetch, port: settings.port }, (info) => {
    log(`api listening on http://localhost:${info.port} (contract ${settings.contractId})`);
  });
  const stop = () => {
    log("shutting down");
    controller.abort();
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

/** The demo bounties point at patchwork://demo/bounty/...; copy those files in. */
function runSeedDemo(settings: Settings): void {
  for (const name of ["spec.json", "public_examples.jsonl"]) {
    const target = join(settings.storageDir, "demo", "bounty", name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(resolve(ROOT, "demo", "bounty", name), target);
    log(`seeded patchwork://demo/bounty/${name}`);
  }
}

async function main(): Promise<void> {
  loadEnvFile();
  const settings = loadSettings();
  const command = process.argv[2] ?? "serve";
  switch (command) {
    case "serve":
      return runServe(settings);
    case "sync":
      return runSync(settings);
    case "seed-demo":
      return runSeedDemo(settings);
    default:
      console.error(`unknown command: ${command}\nusage: patchwork-api [serve|sync|seed-demo]`);
      process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});

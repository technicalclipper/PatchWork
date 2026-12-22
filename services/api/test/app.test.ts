import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type { Hono } from "hono";
import { createApp, parseAmount } from "../src/app.ts";
import { signMessage, batchUploadMessage, uploadMessage } from "../src/auth.ts";
import { Db } from "../src/db.ts";
import { Indexer } from "../src/indexer.ts";
import { LiveHub } from "../src/live.ts";
import { storageFetcher } from "../src/specs.ts";
import { Storage } from "../src/storage.ts";
import { AGENT, FakeChain, NOW, OWNER, bounty, event, submission, tempDir } from "./fakes.ts";

const PUBLIC_URL = "http://api.test";

const SIGNER = Keypair.random();

/** A signed POST /uploads, as an owner or agent client sends it. */
function upload(app: Hono, req: { kind: string; sha256: string; size: number; bountyId?: number }, signer = SIGNER) {
  const signature = signMessage(signer, uploadMessage(req.kind, req.sha256, req.size, req.bountyId ?? null));
  return json(app, "/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...req, address: signer.publicKey(), signature }),
  });
}

async function json(app: Hono, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await app.request(path, init);
  return { status: response.status, body: await response.json() };
}

describe("api routes", () => {
  let chain: FakeChain;
  let app: Hono;
  let storage: Storage;
  let root: string;
  let hub: LiveHub;

  beforeEach(async () => {
    root = tempDir();
    mkdirSync(join(root, "specs"), { recursive: true });
    writeFileSync(join(root, "specs", "1.json"), JSON.stringify({ title: "Sarcasm", task: "sarcasm" }));
    writeFileSync(join(root, "specs", "2.json"), JSON.stringify({ title: "Maths", task: "math" }));

    chain = new FakeChain();
    chain.addBounty(bounty(1, { reward: "2000000000" }));
    chain.addBounty(bounty(2, { reward: "500000000", deadline: NOW - 10, submissionCount: 1 }));
    chain.addSubmission(submission(2, 1));
    chain.addBounty(bounty(3, { status: "Settled", winner: 1, ownerKey: "beef", submissionCount: 1, scoredCount: 1 }));
    chain.addSubmission(submission(3, 1, { score: 9000, regression: 0, clean: true, eligible: true }));
    chain.log.push(event("bounty_created", 1, OWNER, { reward: "2000000000" }, 50));
    chain.log.push(event("entry_registered", 1, AGENT, { entry_fee: "5000000", paid_on_chain: true }, 51));

    const db = new Db(":memory:");
    hub = new LiveHub(db);
    storage = new Storage(root, randomBytes(32));
    const indexer = new Indexer(chain, db, storageFetcher(storage));
    await indexer.updateLedger();
    await indexer.syncState();
    await indexer.pollEvents();
    app = createApp({
      db,
      chain,
      indexer,
      storage,
      settings: {
        publicUrl: PUBLIC_URL,
        webOrigin: "http://localhost:3000",
        contractId: "CCONTRACT",
        networkPassphrase: "Test SDF Network ; September 2015",
        rpcUrl: "https://rpc.test",
        evaluatorSealKey: "41".repeat(32),
        x402Network: "stellar:testnet",
      },
    });
  });

  test("lists open bounties by default", async () => {
    const { status, body } = await json(app, "/bounties");
    assert.equal(status, 200);
    assert.deepEqual(body.items.map((b: any) => b.id), [1]);
    assert.equal(body.items[0].title, "Sarcasm");
    assert.equal(body.items[0].status, "open");
    assert.equal(body.items[0].specUrl, `${PUBLIC_URL}/files/specs/1.json`);
  });

  test("filters by status, type and reward", async () => {
    const ids = async (query: string) => (await json(app, `/bounties?${query}`)).body.items.map((b: any) => b.id);
    assert.deepEqual(await ids("status=scoring"), [2]);
    assert.deepEqual(await ids("status=settled"), [3]);
    assert.deepEqual(await ids("status=all"), [3, 2, 1]);
    assert.deepEqual(await ids("status=all&sort=reward"), [1, 3, 2]);
    assert.deepEqual(await ids("status=all&type=math"), [2]);
    assert.deepEqual(await ids("status=all&min_reward=100"), [3, 1]);
    assert.deepEqual(await ids("status=all&min_reward=100.0000001"), [1]);
    assert.deepEqual(await ids("status=all&limit=1&offset=1"), [2]);
  });

  test("rejects bad queries", async () => {
    assert.equal((await json(app, "/bounties?status=closed")).status, 400);
    assert.equal((await json(app, "/bounties?min_reward=-1")).status, 400);
    assert.equal((await json(app, "/bounties?owner=nobody")).status, 400);
    assert.equal((await json(app, "/bounties?limit=1000")).status, 400);
  });

  test("bounty detail includes submissions, entries and events", async () => {
    const { status, body } = await json(app, "/bounties/1");
    assert.equal(status, 200);
    assert.equal(body.spec.title, "Sarcasm");
    assert.equal(body.entries[0].agent, AGENT);
    assert.deepEqual(body.events.map((e: any) => e.type), ["entry_registered", "bounty_created"]);

    const settled = (await json(app, "/bounties/3")).body;
    assert.equal(settled.ownerKey, "beef");
    assert.equal(settled.submissions[0].score, 9000);
    assert.equal(settled.submissions[0].blobUrl, `${PUBLIC_URL}/files/fixes/${"ef".repeat(32)}.sealed`);
    assert.equal("sealedKey" in settled.submissions[0], false);
    assert.equal(settled.submissions[0].reportUrl, null);
  });

  test("links and serves the evaluator's published score report", async () => {
    mkdirSync(join(root, "reports"), { recursive: true });
    writeFileSync(join(root, "reports", "3-1.json"), JSON.stringify({ score_bps: 9000, examples: [] }));
    const settled = (await json(app, "/bounties/3")).body;
    assert.equal(settled.submissions[0].reportUrl, `${PUBLIC_URL}/files/reports/3-1.json`);
    const file = await app.request("/files/reports/3-1.json");
    assert.equal(file.status, 200);
    assert.equal(((await file.json()) as { score_bps: number }).score_bps, 9000);
  });

  test("a bounty not indexed yet is read from the chain", async () => {
    chain.addBounty(bounty(4));
    const { status, body } = await json(app, "/bounties/4");
    assert.equal(status, 200);
    assert.equal(body.id, 4);
  });

  test("unknown bounty is a 404", async () => {
    assert.equal((await json(app, "/bounties/99")).status, 404);
    assert.equal((await json(app, "/bounties/abc")).status, 400);
  });

  test("agent profile", async () => {
    const { status, body } = await json(app, `/agents/${AGENT}`);
    assert.equal(status, 200);
    assert.equal(body.level, 1);
    assert.equal(body.stats.wins, 1);
    assert.deepEqual(body.submissions.map((s: any) => `${s.bountyId}/${s.id}`).sort(), ["2/1", "3/1"]);
    assert.equal((await json(app, "/agents/not-an-address")).status, 400);
  });

  test("config exposes what agents need to seal and pay", async () => {
    const { body } = await json(app, "/config");
    assert.equal(body.evaluatorSealKey, "41".repeat(32));
    assert.equal(body.token.decimals, 7);
    assert.equal(body.uploads.test_set.public, false);
  });

  test("upload round trip", async () => {
    const data = Buffer.from(JSON.stringify({ title: "New bounty" }));
    const sha256 = createHash("sha256").update(data).digest("hex");

    const granted = await upload(app, { kind: "spec", sha256, size: data.length });
    assert.equal(granted.status, 201);
    assert.equal(granted.body.uri, `patchwork://specs/${sha256}.json`);
    const uploadPath = new URL(granted.body.uploadUrl).pathname;

    const put = await json(app, uploadPath, { method: "PUT", body: data });
    assert.equal(put.status, 201);

    const file = await app.request(`/files/specs/${sha256}.json`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), data);

    const again = await upload(app, { kind: "spec", sha256, size: data.length });
    assert.equal(again.status, 200);
    assert.equal(again.body.exists, true);
  });

  test("upload requests must be signed by the address they name", async () => {
    const base = { kind: "spec", sha256: "a".repeat(64), size: 10 };
    const message = uploadMessage("spec", "a".repeat(64), 10, null);
    const other = Keypair.random();
    const post = (body: unknown) =>
      json(app, "/uploads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post({ ...base, address: SIGNER.publicKey(), signature: signMessage(other, message) })).status, 401);
    assert.equal((await post({ ...base, address: SIGNER.publicKey(), signature: signMessage(SIGNER, `${message}x`) })).status, 401);
    assert.equal((await post({ ...base, address: SIGNER.publicKey(), signature: "bm90IGEgc2ln" })).status, 401);
    assert.equal((await post(base)).status, 400);
  });

  test("a batch of bounty files goes under one signature", async () => {
    const files = [
      { kind: "spec", sha256: "1".repeat(64), size: 10 },
      { kind: "examples", sha256: "2".repeat(64), size: 20 },
      { kind: "test_set", sha256: "3".repeat(64), size: 30 },
    ];
    const post = (body: unknown) =>
      json(app, "/uploads/batch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const signature = signMessage(SIGNER, batchUploadMessage(files));
    const ok = await post({ address: SIGNER.publicKey(), signature, files });
    assert.equal(ok.status, 201);
    assert.deepEqual(ok.body.files.map((f: any) => f.uri), [
      `patchwork://specs/${"1".repeat(64)}.json`,
      `patchwork://examples/${"2".repeat(64)}.jsonl`,
      `patchwork://test-sets/${"3".repeat(64)}.sealed`,
    ]);
    assert.ok(ok.body.files.every((f: any) => f.uploadUrl));
    // The signature covers the exact list: changing a file breaks it.
    const changed = [...files.slice(0, 2), { ...files[2]!, size: 31 }];
    assert.equal((await post({ address: SIGNER.publicKey(), signature, files: changed })).status, 401);
    // Fixes are never part of a batch.
    const fix = [{ kind: "fix", sha256: "4".repeat(64), size: 5 }];
    assert.equal((await post({ address: SIGNER.publicKey(), signature: signMessage(SIGNER, batchUploadMessage(fix)), files: fix })).status, 400);
  });

  test("only agents who entered may upload a fix", async () => {
    const fix = { kind: "fix", sha256: "b".repeat(64), size: 100 };
    assert.equal((await upload(app, fix)).status, 400, "bountyId required");
    assert.equal((await upload(app, { ...fix, bountyId: 1 })).status, 403);
    chain.entries.set(`1/${SIGNER.publicKey()}`, 0);
    assert.equal((await upload(app, { ...fix, bountyId: 1 })).status, 201);
  });

  test("daily upload quota per signer, each file counted once", async () => {
    const big = 400 * 1024 * 1024;
    for (let i = 0; i < 5; i++) {
      const res = await upload(app, { kind: "adapter", sha256: String(i).repeat(64), size: big });
      assert.equal(res.status, 201, `upload ${i}`);
    }
    // Asking again for a file already granted does not count twice.
    assert.equal((await upload(app, { kind: "adapter", sha256: "0".repeat(64), size: big })).status, 201);
    assert.equal((await upload(app, { kind: "adapter", sha256: "9".repeat(64), size: big })).status, 429);
    // Another signer has their own quota.
    assert.equal((await upload(app, { kind: "adapter", sha256: "9".repeat(64), size: big }, Keypair.random())).status, 201);
  });

  test("upload refusals", async () => {
    assert.equal((await upload(app, { kind: "weights.pkl", sha256: "a".repeat(64), size: 1 })).status, 400);
    assert.equal((await upload(app, { kind: "spec", sha256: "a".repeat(64), size: 10 ** 9 })).status, 413);
    assert.equal((await json(app, "/uploads/forged.token", { method: "PUT", body: "x" })).status, 403);
    assert.equal((await json(app, "/uploads", { method: "POST", body: "{not json" })).status, 400);
  });

  test("paid entry is off without an evaluator key", async () => {
    const res = await json(app, "/bounties/1/enter", { method: "POST" });
    assert.equal(res.status, 503);
  });

  test("live console history and runs", async () => {
    hub.publish(AGENT, { type: "think", run: "r1", msg: "hello" });
    hub.publish(AGENT, { type: "train", run: "r1", progress: 0.5, loss: 0.4 });
    hub.publish(AGENT, { type: "eval", run: "r2", score: 8000 });
    const live = (await json(app, `/agents/${AGENT}/live?run=r1`)).body;
    assert.deepEqual(live.items.map((e: any) => e.type), ["think", "train"]);
    assert.equal(live.items[1].data.loss, 0.4);
    const runs = (await json(app, `/agents/${AGENT}/runs`)).body;
    assert.deepEqual(runs.items.map((r: any) => r.run).sort(), ["r1", "r2"]);
  });

  test("hidden test sets and paths outside storage are never served", async () => {
    mkdirSync(join(root, "test-sets"), { recursive: true });
    writeFileSync(join(root, "test-sets", "t.sealed"), "secret");
    assert.equal((await app.request("/files/test-sets/t.sealed")).status, 404);
    // Encoded dots are either normalised by URL parsing (then refused as private) or rejected.
    assert.ok([400, 404].includes((await app.request("/files/specs/%2e%2e/test-sets/t.sealed")).status));
    assert.equal((await app.request("/files/specs%2f..%2ftest-sets%2ft.sealed")).status, 400);
    assert.equal((await app.request("/files/.tmp/x")).status, 400);
  });

  test("activity feed pages newest first", async () => {
    const first = (await json(app, "/activity?limit=1")).body;
    assert.equal(first.items[0].type, "entry_registered");
    const second = (await json(app, `/activity?limit=1&before=${first.next}`)).body;
    assert.equal(second.items[0].type, "bounty_created");
  });

  test("activity filters by bounty owner and event type", async () => {
    const created = (await json(app, "/activity?types=bounty_created")).body.items;
    assert.ok(created.length > 0 && created.every((e: any) => e.type === "bounty_created"));
    const owner = created[0].account;
    const mine = (await json(app, `/activity?owner=${owner}&types=bounty_created,settled,refunded`)).body.items;
    assert.ok(mine.length > 0);
    assert.ok(mine.every((e: any) => ["bounty_created", "settled", "refunded"].includes(e.type)));
    assert.deepEqual((await json(app, `/activity?owner=${"G".padEnd(56, "A")}`)).body.items, []);
  });
});

describe("parseAmount", () => {
  test("converts decimal token amounts to 7-decimal units", () => {
    assert.equal(parseAmount("1"), 10_000_000n);
    assert.equal(parseAmount("0.5"), 5_000_000n);
    assert.equal(parseAmount("100.0000001"), 1_000_000_001n);
  });

  test("rejects malformed amounts", () => {
    for (const bad of ["", "-1", "1e5", "1.", "abc", "0.00000001"]) assert.throws(() => parseAmount(bad));
  });
});

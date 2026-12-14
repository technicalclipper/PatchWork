import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { Db, effectiveStatus } from "../src/db.ts";
import { cursorLedger, Indexer } from "../src/indexer.ts";
import type { SpecFetcher } from "../src/specs.ts";
import { AGENT, FakeChain, NOW, OWNER, bounty, event, submission } from "./fakes.ts";

const SPECS: Record<string, string> = {
  "patchwork://specs/1.json": JSON.stringify({ title: "Fix sarcasm", task: "sarcasm" }),
  "patchwork://specs/2.json": JSON.stringify({ title: "Fix maths", task: "math" }),
};

const fetchSpec: SpecFetcher = async (uri) => {
  const text = SPECS[uri];
  if (text === undefined) throw new Error(`${uri} is not in storage`);
  return text;
};

describe("indexer", () => {
  let chain: FakeChain;
  let db: Db;
  let indexer: Indexer;

  beforeEach(() => {
    chain = new FakeChain();
    db = new Db(":memory:");
    indexer = new Indexer(chain, db, fetchSpec);
  });

  test("syncState copies bounties, submissions, reveals and specs", async () => {
    chain.addBounty(bounty(1, { submissionCount: 1, scoredCount: 1, status: "Settled", winner: 1, ownerKey: "aa" }));
    chain.addSubmission(submission(1, 1, { score: 9000, regression: -10, clean: true, eligible: true }));
    chain.reveals.set(1, { testUri: "patchwork://reveals/x.jsonl", salt: "11".repeat(32), revealedAt: NOW });
    chain.addBounty(bounty(2));

    assert.equal(await indexer.syncState(), 2);

    const b1 = db.getBounty(1);
    assert.equal(b1?.status, "Settled");
    assert.equal(b1?.title, "Fix sarcasm");
    assert.equal(b1?.task, "sarcasm");
    assert.equal(db.submissions(1)[0]?.score, 9000);
    assert.equal(db.reveal(1)?.salt, "11".repeat(32));
    assert.equal(db.getBounty(2)?.task, "math");
  });

  test("finished and revealed bounties are not re-read", async () => {
    chain.addBounty(bounty(1, { status: "Refunded" }));
    chain.reveals.set(1, { testUri: "x", salt: "00".repeat(32), revealedAt: NOW });
    chain.addBounty(bounty(2));
    await indexer.syncState();
    chain.calls = [];
    await indexer.syncState();
    assert.deepEqual(chain.calls, ["get_bounty 2"]);
  });

  test("scored submissions are not fetched again", async () => {
    chain.addBounty(bounty(1, { submissionCount: 2 }));
    chain.addSubmission(submission(1, 1, { score: 5000, regression: 0, clean: true }));
    chain.addSubmission(submission(1, 2));
    await indexer.refreshBounty(1);
    chain.calls = [];
    await indexer.refreshBounty(1);
    assert.deepEqual(chain.calls, ["get_bounty 1", "get_submission 1/2"]);
  });

  test("events are stored once and the bounties they touch are re-read", async () => {
    chain.addBounty(bounty(1));
    chain.log.push(event("bounty_created", 1, OWNER, { reward: "1000000000" }, 50));
    await indexer.pollEvents();
    assert.equal(db.getBounty(1)?.entryCount, 0);

    // Ledgers later the agent enters: the contract state changes and an event appears.
    chain.latest = 2000;
    chain.addBounty(bounty(1, { entryCount: 1 }));
    chain.log.push(event("entry_registered", 1, AGENT, { entry_fee: "5000000", paid_on_chain: false }, 1500));
    const fresh = await indexer.pollEvents();

    assert.deepEqual(fresh.map((e) => e.type), ["entry_registered"]);
    assert.equal(db.getBounty(1)?.entryCount, 1);
    const [entry] = db.entries({ bountyId: 1 });
    assert.equal(entry?.agent, AGENT);
    assert.equal(entry?.paidOnChain, false);
    assert.equal(db.events({ bountyId: 1 }).length, 2);

    // Nothing new: nothing stored, nothing re-read.
    chain.calls = [];
    assert.equal((await indexer.pollEvents()).length, 0);
    assert.deepEqual(chain.calls, []);
  });

  test("a failed refresh is retried when the page is read again", async () => {
    chain.log.push(event("bounty_created", 7, OWNER, {}, 50));
    // The event arrives before the bounty can be read (e.g. an RPC hiccup).
    await assert.rejects(indexer.pollEvents());
    assert.equal(db.getBounty(7), null);

    chain.addBounty(bounty(7));
    await indexer.pollEvents();
    assert.ok(db.getBounty(7));
  });

  test("pages through more events than fit in one response", async () => {
    for (let id = 1; id <= 3; id++) chain.addBounty(bounty(id));
    for (let i = 0; i < 450; i++) chain.log.push(event("entry_registered", (i % 3) + 1, `G${i}`, {}, 100 + i));
    const fresh = await indexer.pollEvents();
    assert.equal(fresh.length, 450);
    assert.equal(db.entries({}).length, 450);
  });

  test("an expired cursor falls back to a state sync", async () => {
    chain.addBounty(bounty(1));
    chain.log.push(event("bounty_created", 1, OWNER, {}, 50));
    await indexer.pollEvents();

    chain.addBounty(bounty(2));
    chain.log.push(event("bounty_created", 2, OWNER, {}, 70));
    chain.expireCursors = true;
    await indexer.pollEvents();

    assert.ok(db.getBounty(2), "bounty 2 recovered from contract state");
  });

  test("missing specs are recorded and retried on the next sync", async () => {
    chain.addBounty(bounty(1, { status: "Refunded", specUri: "patchwork://specs/late.json" }));
    chain.reveals.set(1, { testUri: "x", salt: "00".repeat(32), revealedAt: NOW });
    await indexer.syncState();
    assert.match(db.getBounty(1)?.specError ?? "", /not in storage/);

    SPECS["patchwork://specs/late.json"] = JSON.stringify({ title: "Late spec" });
    await indexer.syncState();
    assert.equal(db.getBounty(1)?.title, "Late spec");
    assert.equal(db.getBounty(1)?.specError, null);
    delete SPECS["patchwork://specs/late.json"];
  });

  test("ledger time comes from the chain, not the local clock", async () => {
    chain.closeTime = NOW + 5377;
    await indexer.updateLedger();
    assert.equal(indexer.ledgerTime(), NOW + 5377);
  });
});

describe("helpers", () => {
  test("cursorLedger reads the ledger out of a TOID cursor", () => {
    assert.equal(cursorLedger("0026800969589293056-0000000001"), 6240087);
  });

  test("open bounties past the deadline are reported as scoring", () => {
    assert.equal(effectiveStatus("Open", NOW + 1, NOW), "open");
    assert.equal(effectiveStatus("Open", NOW, NOW), "scoring");
    assert.equal(effectiveStatus("Settled", NOW + 1, NOW), "settled");
    assert.equal(effectiveStatus("Refunded", NOW - 1, NOW), "refunded");
  });
});

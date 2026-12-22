import assert from "node:assert/strict";
import { test } from "node:test";
import { expectedWinner, publicUrl, runChecks, type ChainBounty, type ChainSubmission, type VerifyInput } from "../src/lib/verify.ts";

const API = "http://api.test";
const row = (id: string, text: string, label = "sarcastic") => JSON.stringify({ id, text, label });
const TEST = [row("t1", "Area man wins argument with toaster"), row("t2", "Senate passes budget", "not_sarcastic")].join("\n") + "\n";

function input(over: Partial<VerifyInput> = {}, bounty: Partial<ChainBounty> = {}, subs?: ChainSubmission[]): VerifyInput {
  return {
    bounty: { id: 1, status: "Settled", testHash: "ab".repeat(32), specUri: "patchwork://specs/x.json", targetScore: 8000, maxRegression: 200, submissionCount: 2, scoredCount: 2, winner: 2, ownerKeyReleased: true, ...bounty },
    submissions: subs ?? [
      { id: 1, agent: "GA", score: 7000, regression: 0 },
      { id: 2, agent: "GB", score: 9000, regression: 100 },
    ],
    reveal: { testUri: "patchwork://reveals/1.jsonl", salt: "00".repeat(32), revealedAt: 1 },
    commitment: "ab".repeat(32),
    testText: TEST,
    spec: { task: "sarcasm", hidden_test: { examples: 2 } },
    publicFiles: { public_examples: row("p1", "Dog elected mayor") + "\n" },
    ...over,
  };
}
const states = (v: VerifyInput) => Object.fromEntries(runChecks(v).map((c) => [c.id, c.state]));

test("a clean settled bounty passes every check", () => {
  assert.deepEqual(states(input()), { finished: "pass", revealed: "pass", commitment: "pass", size: "pass", valid: "pass", "no-leak": "pass", winner: "pass", key: "pass" });
});

test("a test set changed after creation fails the commitment and stops there", () => {
  const s = states(input({ commitment: "cd".repeat(32) }));
  assert.equal(s.commitment, "fail");
  assert.equal(s.winner, undefined);
});

test("hidden examples found in the public data are flagged, ignoring case and spacing", () => {
  const checks = runChecks(input({ publicFiles: { train_pool: row("x", "area  MAN wins argument with toaster") + "\n" } }));
  const leak = checks.find((c) => c.id === "no-leak")!;
  assert.equal(leak.state, "fail");
  assert.match(leak.detail, /1 of 1 train pool/);
});

test("the wrong winner, a missing key and an unrevealed test set fail", () => {
  assert.equal(states(input({}, { winner: 1 })).winner, "fail");
  assert.equal(states(input({}, { ownerKeyReleased: false })).key, "fail");
  assert.deepEqual(states(input({ reveal: null })), { finished: "pass", revealed: "fail" });
  assert.deepEqual(states(input({}, { status: "Open" })), { finished: "fail" });
});

test("a refund with an eligible fix fails", () => {
  assert.equal(states(input({}, { status: "Refunded", winner: null })).winner, "fail");
  const none = input({}, { status: "Refunded", winner: null }, [{ id: 1, agent: "GA", score: 7000, regression: 0 }]);
  assert.equal(states(none).winner, "pass");
});

test("the winner rule matches the contract: highest eligible, earlier on a tie", () => {
  const subs = [
    { id: 1, agent: "A", score: 9000, regression: 300 }, // over the regression limit
    { id: 2, agent: "B", score: 8500, regression: 0 },
    { id: 3, agent: "C", score: 8500, regression: -50 },
    { id: 4, agent: "D", score: null, regression: null },
  ];
  assert.equal(expectedWinner(subs, 8000, 200), 2);
  assert.equal(expectedWinner(subs, 9000, 200), null);
});

test("public addresses for chain and spec URIs", () => {
  assert.equal(publicUrl("patchwork://reveals/4.jsonl", API), "http://api.test/files/reveals/4.jsonl");
  assert.equal(publicUrl("https://github.com/o/r/blob/main/a/b.jsonl", API), "https://raw.githubusercontent.com/o/r/main/a/b.jsonl");
  assert.match(publicUrl("demo/bounty/spec.json", API)!, /^https:\/\/raw\.githubusercontent\.com\/.+\/main\/demo\/bounty\/spec\.json$/);
  assert.equal(publicUrl("../etc/passwd", API), null);
  assert.equal(publicUrl("file:///etc/passwd", API), null);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChainSubmission } from "../src/chain.ts";
import type { EntryRow } from "../src/db.ts";
import { reputation, winPoints, type RepBounty, type ReputationInput } from "../src/reputation.ts";

const A = "GAGENTA";
const B = "GAGENTB";
const OWNER = "GOWNER";
const DAY = 86_400;
const NOW = 1_000 * DAY;

let nextSub = 1;
function sub(bountyId: number, agent: string, score: number | null, clean = true): ChainSubmission {
  return { bountyId, id: nextSub++, agent, fixHash: "", blobUri: "", sealedKey: "", submittedAt: 0, score, regression: 0, clean, eligible: clean };
}
function entry(bountyId: number, agent: string): EntryRow {
  return { bountyId, agent, entryFee: "0", paidOnChain: true, txHash: "", closedAt: "" };
}

/** A settled bounty won by `subs[winner]`. */
function world(specs: { id: number; owner?: string; reward?: number; target?: number; ageDays?: number; subs: ChainSubmission[]; winner?: number | null; task?: string }[], entries: EntryRow[] = []): ReputationInput {
  const bounties = new Map<number, RepBounty>();
  const submissions = new Map<number, ChainSubmission[]>();
  for (const s of specs) {
    const winner = s.winner === undefined ? s.subs[0]?.id ?? null : s.winner;
    bounties.set(s.id, {
      id: s.id,
      owner: s.owner ?? OWNER,
      reward: String(BigInt(s.reward ?? 100) * 10_000_000n),
      targetScore: s.target ?? 8000,
      deadline: NOW - (s.ageDays ?? 0) * DAY,
      status: winner === null ? "Refunded" : "Settled",
      winner,
      title: `Bounty ${s.id}`,
      task: s.task ?? "sarcasm",
    });
    submissions.set(s.id, s.subs);
  }
  return { bounties, submissions, entries };
}

test("a solo win on a 100-token bounty, just at the target", () => {
  const rep = reputation(A, world([{ id: 1, subs: [sub(1, A, 8000)] }], [entry(1, A)]), NOW);
  assert.equal(rep.wins.length, 1);
  // 10 x log2(11) x 0.4 = 13.84
  assert.equal(rep.wins[0]!.points, 13.84);
  assert.equal(rep.score, 14);
  assert.deepEqual(rep.reliability, { entered: 1, submitted: 1, rate: 1 });
  assert.deepEqual(rep.specialties, [{ task: "sarcasm", label: "Tone", wins: 1, tier: "Novice" }]);
});

test("competition, margin and size raise a win's points; age lowers them", () => {
  const base = { reward: 100, competitors: 1, margin: 0, ageDays: 0, selfFunded: false };
  const p = winPoints(base);
  assert.ok(winPoints({ ...base, competitors: 5 }) === p * 2.5);
  assert.ok(Math.abs(winPoints({ ...base, margin: 1 }) - p * 1.5) < 1e-9);
  assert.ok(winPoints({ ...base, reward: 1000 }) > 1.9 * p);
  assert.ok(winPoints({ ...base, reward: 1 }) < p / 10);
  assert.ok(Math.abs(winPoints({ ...base, ageDays: 180 }) - p / 2) < 1e-9);
  assert.equal(winPoints({ ...base, selfFunded: true }), 0);
});

test("wins on your own bounties count for nothing", () => {
  const rep = reputation(A, world([{ id: 1, owner: A, subs: [sub(1, A, 9000)] }]), NOW);
  assert.equal(rep.wins[0]!.selfFunded, true);
  assert.equal(rep.score, 0);
  assert.deepEqual(rep.specialties, []);
});

test("points from one poster are capped", () => {
  const specs = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, reward: 1000, subs: [sub(i + 1, A, 9000), sub(i + 1, B, 7000)] }));
  const rep = reputation(A, world(specs), NOW);
  assert.equal(rep.points, 100);
  assert.equal(rep.capped.length, 1);
  assert.ok(rep.capped[0]!.points > 100);
  assert.deepEqual(rep.specialties[0], { task: "sarcasm", label: "Tone", wins: 12, tier: "Expert" });
});

test("entering without submitting lowers the score", () => {
  const input = world(
    [{ id: 1, subs: [sub(1, A, 9000)] }, { id: 2, subs: [sub(2, B, 9000)] }, { id: 3, subs: [], winner: null }],
    [entry(1, A), entry(2, A), entry(3, A)],
  );
  const rep = reputation(A, input, NOW);
  assert.deepEqual(rep.reliability, { entered: 3, submitted: 1, rate: 0.33 });
  assert.equal(rep.score, Math.round(rep.points * (0.5 + 0.5 / 3)));
});

test("lost bounties and clean rate", () => {
  const input = world([{ id: 1, subs: [sub(1, B, 9500), sub(1, A, 9000, false)] }]);
  const rep = reputation(A, input, NOW);
  assert.equal(rep.wins.length, 0);
  assert.equal(rep.cleanRate, 0);
  assert.equal(reputation(B, input, NOW).wins[0]!.competitors, 2);
});

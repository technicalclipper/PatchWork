import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { leaderboard, phase, standing } from "../src/lib/bounty.ts";
import type { Submission } from "../src/lib/types.ts";

const sub = (id: number, score: number | null, o: Partial<Submission> = {}): Submission => ({
  bountyId: 1, id, agent: `G${id}`, fixHash: "f", blobUri: "", blobUrl: null, submittedAt: 100 + id,
  score, regression: score === null ? null : 0, clean: score !== null, eligible: score !== null && score >= 8000,
  reportUrl: null, ...o,
});
const open = { winner: null, leader: 2, targetScore: 8000, status: "open" as const };

describe("bounty", () => {
  test("standings", () => {
    assert.equal(standing(sub(1, null), open), "awaiting");
    assert.equal(standing(sub(1, 0, { regression: 10_000, clean: false }), open), "rejected");
    assert.equal(standing(sub(1, 9500, { regression: 500, clean: false }), open), "regressed");
    assert.equal(standing(sub(1, 7000), open), "below-target");
    assert.equal(standing(sub(2, 9000), open), "leading");
    assert.equal(standing(sub(3, 8500), open), "eligible");
    assert.equal(standing(sub(2, 9000), { ...open, status: "settled", winner: 2 }), "winner");
  });

  test("leaderboard order and ranks", () => {
    const board = leaderboard(
      [sub(1, 7000), sub(2, 9000), sub(3, 9500, { regression: 500, clean: false }), sub(4, null), sub(5, 8500), sub(6, 8500)],
      open,
    );
    assert.deepEqual(board.map((s) => s.id), [2, 5, 6, 1, 3, 4]);
    assert.deepEqual(board.map((s) => s.rank), [1, 2, 3, 4, 5, null]);
  });

  test("phase tells a passed deadline apart", () => {
    assert.equal(phase({ status: "open", deadline: 200 }, 100), "open");
    assert.equal(phase({ status: "open", deadline: 200 }, 300), "awaiting-settlement");
    assert.equal(phase({ status: "settled", deadline: 200 }, 300), "settled");
  });
});

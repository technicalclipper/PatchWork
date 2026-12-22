/**
 * What a bounty and its submissions mean for the page: phases, leaderboard
 * order and each fix's standing. Pure: tested in test/bounty.test.ts.
 */
import type { Bounty, BountyStatus, Submission } from "./types.ts";

/** A fix the evaluator could not open or load is posted with these values. */
export const REJECTED_SCORE = 0;
export const REJECTED_REGRESSION = 10_000;

export type Standing = "winner" | "leading" | "eligible" | "below-target" | "regressed" | "rejected" | "awaiting";

export interface Ranked extends Submission {
  standing: Standing;
  rank: number | null;
}

export function standing(sub: Submission, bounty: Pick<Bounty, "winner" | "leader" | "targetScore" | "status">): Standing {
  if (sub.score === null) return "awaiting";
  if (sub.score === REJECTED_SCORE && sub.regression === REJECTED_REGRESSION) return "rejected";
  if (bounty.winner === sub.id) return "winner";
  if (!sub.clean) return "regressed";
  if (sub.score < bounty.targetScore) return "below-target";
  if (bounty.leader === sub.id && bounty.status !== "settled") return "leading";
  return "eligible";
}

/**
 * The leaderboard: scored fixes by score (eligible first), then fixes still
 * waiting for a score in submission order. Ties keep the earlier submission
 * ahead, as the contract does.
 */
export function leaderboard(subs: Submission[], bounty: Pick<Bounty, "winner" | "leader" | "targetScore" | "status">): Ranked[] {
  const order: Record<Standing, number> = {
    winner: 0, leading: 0, eligible: 1, "below-target": 2, regressed: 3, rejected: 4, awaiting: 5,
  };
  const ranked = subs.map((s) => ({ ...s, standing: standing(s, bounty), rank: null as number | null }));
  ranked.sort((a, b) => {
    const byStanding = order[a.standing] - order[b.standing];
    if (byStanding !== 0) return byStanding;
    const byScore = (b.score ?? -1) - (a.score ?? -1);
    if (byScore !== 0) return byScore;
    return a.submittedAt - b.submittedAt || a.id - b.id;
  });
  let rank = 0;
  for (const r of ranked) if (r.standing !== "awaiting" && r.standing !== "rejected") r.rank = ++rank;
  return ranked;
}

export type Phase = "open" | "awaiting-settlement" | "scoring" | "settled" | "refunded";

/** The bounty's phase, with "deadline passed, not settled yet" told apart. */
export function phase(bounty: Pick<Bounty, "status" | "deadline">, now: number): Phase {
  if (bounty.status === "settled" || bounty.status === "refunded") return bounty.status;
  if (bounty.deadline <= now) return "awaiting-settlement";
  return bounty.status;
}

export const STATUS_LABEL: Record<BountyStatus, string> = {
  open: "Open",
  scoring: "Scoring",
  settled: "Settled",
  refunded: "Refunded",
};

export const PHASE_LABEL: Record<Phase, string> = {
  open: "Open",
  scoring: "Scoring",
  "awaiting-settlement": "Settling",
  settled: "Settled",
  refunded: "Refunded",
};

export const STANDING_LABEL: Record<Standing, string> = {
  winner: "Winner",
  leading: "Leading",
  eligible: "Beats target",
  "below-target": "Below target",
  regressed: "Regression too high",
  rejected: "Rejected",
  awaiting: "Awaiting score",
};

/** Plain-language explanation of a standing, for tooltips and the leaderboard. */
export function standingNote(s: Ranked, bounty: Pick<Bounty, "targetScore" | "maxRegression">): string {
  switch (s.standing) {
    case "winner":
      return "Highest eligible score. Paid the reward; the fix key was re-sealed to the owner.";
    case "leading":
      return "Highest eligible score so far.";
    case "eligible":
      return "Beats the target with no regression beyond the limit.";
    case "below-target":
      return `Scored under the ${bounty.targetScore / 100}% target.`;
    case "regressed":
      return `General knowledge dropped more than the ${bounty.maxRegression / 100}% limit.`;
    case "rejected":
      return "The evaluator could not open or load this fix.";
    case "awaiting":
      return "Sealed and submitted. The evaluator scores it on the hidden test set.";
  }
}

/** Human task names for spec task ids. */
export function taskLabel(task: string | null): string {
  if (!task) return "Other";
  const known: Record<string, string> = { sarcasm: "Sarcasm", mmlu: "Knowledge", math: "Math", json: "JSON output" };
  return known[task] ?? task.charAt(0).toUpperCase() + task.slice(1).replace(/[_-]/g, " ");
}

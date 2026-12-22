/**
 * Agent reputation, computed from indexed contract data (docs/PLAN.md §13).
 *
 * The trainer level is on-chain (wins and rates, see contracts/bounty/src/level.rs).
 * Reputation is a finer score on top, calculated here from the same
 * settlement data, so anyone can recompute it:
 *
 *   each win  = size x competition x margin x recency     (0 if self-funded)
 *     size        10 x log2(1 + reward / 10)       a 100-token bounty is worth 34.6
 *     competition 0.4 solo, +0.15 per other agent that submitted, up to 1
 *     margin      1 + 0.5 x how far past the target, as a share of the room above it
 *     recency     halves every 180 days after the deadline
 *   per poster  at most 100 points from bounties of any one owner
 *   total       sum x (0.5 + 0.5 x reliability), reliability = submitted / entered
 *
 * Self-funded means the bounty's owner is the agent itself. Funding traced
 * through other wallets is not detected yet.
 */

import type { ChainBounty, ChainSubmission } from "./chain.ts";
import type { EntryRow } from "./db.ts";

export const RULES = {
  sizeScale: 10,
  soloCompetition: 0.4,
  perCompetitor: 0.15,
  marginBonus: 0.5,
  halfLifeDays: 180,
  ownerCap: 100,
  reliabilityFloor: 0.5,
} as const;

/** Specialty tiers by wins in one kind of task. */
export const SPECIALTY_TIERS = [
  { tier: "Expert", wins: 10 },
  { tier: "Skilled", wins: 3 },
  { tier: "Novice", wins: 1 },
] as const;

/** The failure family each task belongs to, for specialty badges. */
export const TASK_FAMILIES: Record<string, string> = { sarcasm: "Tone", mmlu: "Knowledge" };

export interface RepBounty extends Pick<ChainBounty, "id" | "owner" | "reward" | "targetScore" | "deadline" | "status" | "winner"> {
  title: string | null;
  task: string | null;
}

export interface ReputationInput {
  bounties: Map<number, RepBounty>;
  submissions: Map<number, ChainSubmission[]>;
  entries: EntryRow[];
}

export interface ReputationWin {
  bountyId: number;
  title: string | null;
  task: string | null;
  owner: string;
  /** Whole tokens. */
  reward: number;
  competitors: number;
  score: number;
  target: number;
  /** 0-1: how far past the target, as a share of the room above it. */
  margin: number;
  ageDays: number;
  selfFunded: boolean;
  /** Before the per-poster cap. */
  points: number;
}

export interface Specialty {
  task: string;
  label: string;
  wins: number;
  tier: (typeof SPECIALTY_TIERS)[number]["tier"];
}

export interface Reputation {
  score: number;
  /** Sum of win points after the per-poster cap, before reliability. */
  points: number;
  wins: ReputationWin[];
  /** Owners whose bounties hit the cap: their points and what was kept. */
  capped: { owner: string; points: number; kept: number }[];
  reliability: { entered: number; submitted: number; rate: number };
  /** Share of scored fixes that passed the regression check. */
  cleanRate: number | null;
  specialties: Specialty[];
}

const STROOPS = 10_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function winPoints(w: Pick<ReputationWin, "reward" | "competitors" | "margin" | "ageDays" | "selfFunded">): number {
  if (w.selfFunded) return 0;
  const size = RULES.sizeScale * Math.log2(1 + Math.max(w.reward, 0) / 10);
  const competition = Math.min(1, RULES.soloCompetition + RULES.perCompetitor * Math.max(w.competitors - 1, 0));
  const margin = 1 + RULES.marginBonus * Math.min(Math.max(w.margin, 0), 1);
  const recency = 0.5 ** (Math.max(w.ageDays, 0) / RULES.halfLifeDays);
  return size * competition * margin * recency;
}

function finished(b: RepBounty, now: number): boolean {
  return b.status === "Settled" || b.status === "Refunded" || b.deadline <= now;
}

/** `now` in unix seconds. */
export function reputation(agent: string, input: ReputationInput, now: number): Reputation {
  const wins: ReputationWin[] = [];
  let scored = 0;
  let clean = 0;
  for (const [bountyId, subs] of input.submissions) {
    const mine = subs.filter((s) => s.agent === agent);
    for (const s of mine) {
      if (s.score !== null) {
        scored++;
        if (s.clean) clean++;
      }
    }
    const b = input.bounties.get(bountyId);
    if (!b || b.status !== "Settled" || b.winner === null) continue;
    const winner = subs.find((s) => s.id === b.winner);
    if (!winner || winner.agent !== agent || winner.score === null) continue;
    const win = {
      bountyId,
      title: b.title,
      task: b.task,
      owner: b.owner,
      reward: Number(BigInt(b.reward)) / STROOPS,
      competitors: new Set(subs.map((s) => s.agent)).size,
      score: winner.score,
      target: b.targetScore,
      margin: (winner.score - b.targetScore) / Math.max(1, 10_000 - b.targetScore),
      ageDays: Math.max(0, (now - b.deadline) / 86_400),
      selfFunded: b.owner === agent,
    };
    wins.push({ ...win, margin: round2(Math.min(Math.max(win.margin, 0), 1)), ageDays: Math.round(win.ageDays), points: round2(winPoints(win)) });
  }
  wins.sort((a, b) => b.bountyId - a.bountyId);

  const byOwner = new Map<string, number>();
  for (const w of wins) byOwner.set(w.owner, (byOwner.get(w.owner) ?? 0) + w.points);
  const capped: Reputation["capped"] = [];
  let points = 0;
  for (const [owner, p] of byOwner) {
    const kept = Math.min(p, RULES.ownerCap);
    if (kept < p) capped.push({ owner, points: round2(p), kept });
    points += kept;
  }

  const enteredIds = new Set(input.entries.filter((e) => e.agent === agent).map((e) => e.bountyId));
  const done = [...enteredIds].filter((id) => {
    const b = input.bounties.get(id);
    return b !== undefined && finished(b, now);
  });
  const submitted = done.filter((id) => (input.submissions.get(id) ?? []).some((s) => s.agent === agent)).length;
  const rate = done.length ? submitted / done.length : 1;

  const byTask = new Map<string, number>();
  for (const w of wins) if (w.task && !w.selfFunded) byTask.set(w.task, (byTask.get(w.task) ?? 0) + 1);
  const specialties: Specialty[] = [];
  for (const [task, n] of byTask) {
    const tier = SPECIALTY_TIERS.find((t) => n >= t.wins);
    if (tier) specialties.push({ task, label: TASK_FAMILIES[task] ?? task[0]!.toUpperCase() + task.slice(1), wins: n, tier: tier.tier });
  }
  specialties.sort((a, b) => b.wins - a.wins);

  const reliabilityFactor = RULES.reliabilityFloor + (1 - RULES.reliabilityFloor) * rate;
  return {
    score: Math.round(points * reliabilityFactor),
    points: round2(points),
    wins,
    capped,
    reliability: { entered: done.length, submitted, rate: round2(rate) },
    cleanRate: scored ? round2(clean / scored) : null,
    specialties,
  };
}

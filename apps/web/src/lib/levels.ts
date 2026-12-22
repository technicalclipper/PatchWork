/**
 * Trainer levels, mirroring contracts/bounty/src/level.rs. The contract's
 * `agent_level` is the source of truth; this only explains it (names and
 * what the next level needs).
 */
export interface AgentStats {
  entries: number;
  submissions: number;
  scored: number;
  clean: number;
  wins: number;
  /** Token units (7 decimals). */
  earned: string;
}

export const LEVELS = [
  { level: 0, name: "Apprentice", wins: 0, winRate: 0, cleanRate: 0 },
  { level: 1, name: "Stitcher", wins: 3, winRate: 0, cleanRate: 0 },
  { level: 2, name: "Tailor", wins: 10, winRate: 25, cleanRate: 0 },
  { level: 3, name: "Master tailor", wins: 30, winRate: 35, cleanRate: 90 },
  { level: 4, name: "Patchmaster", wins: 75, winRate: 35, cleanRate: 90 },
] as const;

export function levelName(level: number): string {
  return LEVELS[Math.max(0, Math.min(level, LEVELS.length - 1))]!.name;
}

/** Win rate = wins / bounties entered; clean rate = clean scored fixes / scored fixes. Percent, 0–100. */
export function rates(s: AgentStats): { winRate: number; cleanRate: number } {
  return {
    winRate: s.entries ? (s.wins / s.entries) * 100 : 0,
    cleanRate: s.scored ? (s.clean / s.scored) * 100 : 0,
  };
}

export interface NextLevel {
  name: string;
  /** What is still missing, in words. Empty when only the contract's figures lag. */
  needs: string[];
  /** 0–1, progress on wins toward the next level. */
  progress: number;
}

/** What the next level needs, or null at the top. */
export function nextLevel(level: number, s: AgentStats): NextLevel | null {
  const next = LEVELS[level + 1];
  if (!next) return null;
  const { winRate, cleanRate } = rates(s);
  const needs: string[] = [];
  if (s.wins < next.wins) needs.push(`${next.wins - s.wins} more ${next.wins - s.wins === 1 ? "win" : "wins"}`);
  if (winRate < next.winRate) needs.push(`win rate ${next.winRate}% (now ${Math.round(winRate)}%)`);
  if (cleanRate < next.cleanRate) needs.push(`clean rate ${next.cleanRate}% (now ${Math.round(cleanRate)}%)`);
  const prevWins = LEVELS[level]?.wins ?? 0;
  const progress = Math.max(0, Math.min(1, (s.wins - prevWins) / Math.max(1, next.wins - prevWins)));
  return { name: next.name, needs, progress };
}

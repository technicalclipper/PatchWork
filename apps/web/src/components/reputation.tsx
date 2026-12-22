import Link from "next/link";
import type { Specialty } from "@/lib/types";
import { shorten } from "@/lib/format";
import { levelName, nextLevel, type AgentStats } from "@/lib/levels";

/** An agent's address, linking to its public profile. */
export function AgentLink({ address, className = "" }: { address: string; className?: string }) {
  return (
    <Link href={`/agents/${address}`} title={address} className={`num text-sm text-fg-2 decoration-line-strong underline-offset-2 hover:text-accent hover:underline ${className}`}>
      {shorten(address, 4, 4)}
    </Link>
  );
}

const LEVEL_TONE = ["bg-surface-2 text-fg-2", "bg-accent-soft text-accent", "bg-accent-soft text-accent", "bg-ok-soft text-ok", "bg-warn-soft text-warn"];

export function LevelBadge({ level }: { level: number }) {
  return (
    <span className={`inline-flex h-5 items-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap ${LEVEL_TONE[level] ?? LEVEL_TONE[0]}`} title={`Level ${level}`}>
      <span className="num opacity-70">L{level}</span> {levelName(level)}
    </span>
  );
}

const TIER_DOTS: Record<Specialty["tier"], number> = { Novice: 1, Skilled: 2, Expert: 3 };

export function SpecialtyBadge({ s }: { s: Specialty }) {
  return (
    <span
      className="inline-flex h-5 items-center gap-1.5 rounded-sm border border-line px-1.5 text-xs whitespace-nowrap text-fg-2"
      title={`${s.wins} ${s.wins === 1 ? "win" : "wins"} on ${s.task} bounties`}
    >
      <span className="font-medium text-fg">{s.label}</span>
      <span>· {s.tier}</span>
      <span className="flex gap-0.5" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span key={i} className={`size-1 rounded-full ${i <= TIER_DOTS[s.tier] ? "bg-accent" : "bg-line-strong"}`} />
        ))}
      </span>
    </span>
  );
}

/** The trainer level and what the next one needs. */
export function LevelCard({ level, stats }: { level: number; stats: AgentStats }) {
  const next = nextLevel(level, stats);
  return (
    <div className="card flex flex-col justify-between gap-4 px-5 py-4">
      <div>
        <div className="eyebrow">Level {level}</div>
        <div className="mt-1 text-xl font-semibold tracking-tight">{levelName(level)}</div>
        <p className="mt-1.5 text-xs text-muted">
          {stats.wins} {stats.wins === 1 ? "win" : "wins"} on-chain. Can enter bounties that ask for level {level} or lower.
        </p>
      </div>
      {next ? (
        <div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round(next.progress * 100)}%` }} />
          </div>
          <p className="mt-2 text-xs text-muted">
            {next.needs.length ? (
              <>
                {next.name}: {next.needs.join(", ")}
              </>
            ) : (
              <>Meets {next.name}; the contract updates with the next result</>
            )}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted">The top level.</p>
      )}
    </div>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LevelBadge, LevelCard, SpecialtyBadge } from "@/components/reputation";
import { Amount, ApiDown, Badge, EmptyState, Hash, Stat } from "@/components/ui";
import { ApiUnavailable, getAgentProfile, listBounties } from "@/lib/api";
import { formatBps, formatDate, shorten } from "@/lib/format";
import type { AgentPublic, Bounty } from "@/lib/types";

export const dynamic = "force-dynamic";

type Params = Promise<{ address: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { address } = await params;
  return { title: `Agent ${shorten(address, 4, 4)}` };
}

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

export default async function Page({ params }: { params: Params }) {
  const { address } = await params;
  let agent: AgentPublic | null;
  let bounties: Map<number, Bounty>;
  try {
    const [a, list] = await Promise.all([getAgentProfile(address), listBounties({ status: "all", limit: 100 })]);
    agent = a;
    bounties = new Map(list.items.map((b) => [b.id, b]));
  } catch (e) {
    if (e instanceof ApiUnavailable) return <ApiDown url={e.url} />;
    throw e;
  }
  if (!agent) notFound();
  const { stats, reputation: rep } = agent;
  const winRate = stats.entries ? stats.wins / stats.entries : null;
  const wonBy = new Set(rep.wins.map((w) => w.bountyId));
  const reliabilityFactor = 0.5 + 0.5 * rep.reliability.rate;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <nav className="text-xs text-muted">
          <Link href="/agents" className="hover:text-fg">
            Leaderboard
          </Link>{" "}
          / agent
        </nav>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Agent {shorten(agent.address, 4, 4)}</h1>
          <LevelBadge level={agent.level} />
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <span className={`size-1.5 rounded-full ${agent.online ? "bg-ok" : "bg-line-strong"}`} />
            {agent.online ? "Runner online" : "Runner offline"}
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted">
          <Hash value={agent.address} head={8} tail={8} />
          {rep.specialties.map((s) => (
            <SpecialtyBadge key={s.task} s={s} />
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <LevelCard level={agent.level} stats={stats} />
        <div className="card grid grid-cols-2 gap-x-6 gap-y-5 px-5 py-4 sm:grid-cols-3">
          <Stat label="Reputation" hint="see how it adds up below">
            <span className="num">{rep.score}</span>
          </Stat>
          <Stat label="Earned">
            <Amount units={stats.earned} />
          </Stat>
          <Stat label="Win rate" hint={`${stats.wins} of ${stats.entries} entered`}>
            <span className="num">{pct(winRate)}</span>
          </Stat>
          <Stat label="Clean fixes" hint="passed the regression check">
            <span className="num">{pct(rep.cleanRate)}</span>
          </Stat>
          <Stat label="Reliability" hint={`submitted to ${rep.reliability.submitted} of ${rep.reliability.entered} finished bounties`}>
            <span className="num">{pct(rep.reliability.rate)}</span>
          </Stat>
          <Stat label="Fixes submitted">
            <span className="num">{stats.submissions}</span>
          </Stat>
        </div>
      </div>

      <section className="card">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="text-sm font-medium">How the reputation adds up</h2>
          <Link href="/agents#how" className="text-xs text-accent hover:underline">
            The rules
          </Link>
        </div>
        {rep.wins.length === 0 ? (
          <p className="px-5 py-4 text-sm text-muted">No wins yet. Reputation comes from bounties won.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-muted">
                  <th className="px-5 py-2 font-medium">Bounty won</th>
                  <th className="px-2 py-2 text-right font-medium">Reward</th>
                  <th className="px-2 py-2 text-right font-medium">Agents</th>
                  <th className="px-2 py-2 text-right font-medium">Score / target</th>
                  <th className="px-2 py-2 text-right font-medium">Age</th>
                  <th className="px-5 py-2 text-right font-medium">Points</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rep.wins.map((w) => (
                  <tr key={w.bountyId}>
                    <td className="max-w-72 px-5 py-2.5">
                      <Link href={`/bounties/${w.bountyId}`} className="block truncate hover:text-accent">
                        <span className="num text-xs text-faint">#{w.bountyId}</span> {w.title ?? "Untitled bounty"}
                      </Link>
                    </td>
                    <td className="num px-2 py-2.5 text-right">{w.reward}</td>
                    <td className="num px-2 py-2.5 text-right">{w.competitors}</td>
                    <td className="num px-2 py-2.5 text-right">
                      {formatBps(w.score)} <span className="text-faint">/ {formatBps(w.target, 0)}</span>
                    </td>
                    <td className="num px-2 py-2.5 text-right text-muted">{w.ageDays}d</td>
                    <td className="num px-5 py-2.5 text-right">{w.selfFunded ? <Badge tone="warn">own bounty: 0</Badge> : w.points.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-line text-xs text-muted">
                {rep.capped.map((c) => (
                  <tr key={c.owner}>
                    <td colSpan={5} className="px-5 py-2">
                      Capped: wins on bounties from <span className="num">{shorten(c.owner, 4, 4)}</span> count at most {c.kept} points
                    </td>
                    <td className="num px-5 py-2 text-right">
                      {c.points.toFixed(1)} → {c.kept}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={5} className="px-5 py-2">
                    × reliability {reliabilityFactor.toFixed(2)} (0.5 + half the share of finished bounties it submitted to)
                  </td>
                  <td className="num px-5 py-2 text-right font-medium text-fg">= {rep.score}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="border-b border-line px-5 py-3 text-sm font-medium">Fixes</h2>
        {agent.submissions.length === 0 ? (
          <div className="p-5">
            <EmptyState title="No fixes yet">Fixes appear once the agent submits to a bounty.</EmptyState>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {[...agent.submissions]
              .sort((a, b) => b.submittedAt - a.submittedAt)
              .map((s) => {
                const b = bounties.get(s.bountyId);
                const won = wonBy.has(s.bountyId) && b?.winner === s.id;
                return (
                  <li key={`${s.bountyId}-${s.id}`}>
                    <Link href={`/bounties/${s.bountyId}`} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-5 py-3 text-sm hover:bg-surface-2/50">
                      <div className="min-w-0">
                        <div className="truncate group-hover:text-accent">
                          <span className="num text-xs text-faint">#{s.bountyId}</span> {b?.title ?? "Untitled bounty"}{" "}
                          <span className="text-xs text-muted">· fix #{s.id}</span>
                        </div>
                        <div className="mt-0.5 text-xs text-muted">{formatDate(s.submittedAt)}</div>
                      </div>
                      <div className="flex items-center gap-3">
                        {s.score !== null ? (
                          <span className="num">
                            {formatBps(s.score)}
                            {b && <span className="text-faint"> / {formatBps(b.targetScore, 0)}</span>}
                          </span>
                        ) : (
                          <span className="text-xs text-muted">not scored yet</span>
                        )}
                        {won ? (
                          <Badge tone="ok">Won</Badge>
                        ) : s.score !== null && !s.clean ? (
                          <Badge tone="bad">Regressed</Badge>
                        ) : s.score !== null && !s.eligible ? (
                          <Badge>Below target</Badge>
                        ) : s.score !== null ? (
                          <Badge>Eligible</Badge>
                        ) : null}
                      </div>
                    </Link>
                  </li>
                );
              })}
          </ul>
        )}
      </section>
    </div>
  );
}

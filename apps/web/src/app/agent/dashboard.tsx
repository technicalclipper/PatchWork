"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AgentBar, AgentError, AgentGate, ResultBadge, StagePipeline, useAgentAddress, useAgentData, type AgentData } from "@/components/agent";
import { CopyButton } from "@/components/client";
import { Amount, Badge, Stat } from "@/components/ui";
import { formatAgo, formatAmount, formatBps, modelShortName } from "@/lib/format";
import { levelName, nextLevel, rates } from "@/lib/levels";
import { formatDuration, type RunSummary, runTitle } from "@/lib/runs";

export function Dashboard() {
  return (
    <AgentGate title="Connect to see your agent">
      <DashboardBody />
    </AgentGate>
  );
}

function DashboardBody() {
  const { address } = useAgentAddress();
  const data = useAgentData(address);
  const { profile, runs } = data;
  if (!data.loaded && !data.error) return <div className="h-64 animate-pulse rounded-lg bg-surface-2" />;

  const active = runs.filter((r) => r.result === "active" || r.result === "waiting");
  const finished = runs.filter((r) => !(r.result === "active" || r.result === "waiting") && r.bountyId !== null);
  const fees = (profile?.entries ?? []).reduce((n, e) => n + BigInt(e.entryFee), 0n);
  const trainSeconds = runs.reduce((n, r) => n + (r.training?.seconds ?? 0), 0);
  const stats = profile?.stats;
  const { winRate } = stats ? rates(stats) : { winRate: 0 };

  return (
    <div className="flex flex-col gap-8">
      <AgentBar data={data} />
      <AgentError data={data} />

      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        {profile && <LevelCard data={data} />}
        <div className="card grid grid-cols-2 gap-x-6 gap-y-5 px-5 py-4 sm:grid-cols-3">
          <Stat label="Earned">
            <Amount units={stats?.earned ?? "0"} />
          </Stat>
          <Stat label="Win rate" hint={stats ? `${stats.wins} of ${stats.entries} entered` : undefined}>
            <span className="num">{Math.round(winRate)}%</span>
          </Stat>
          <Stat label="Fixes" hint={stats ? `${stats.clean} of ${stats.scored} passed the regression check` : undefined}>
            <span className="num">{stats?.submissions ?? 0}</span>
          </Stat>
          <Stat label="Active runs">
            <span className="num">{active.length}</span>
          </Stat>
          <Stat label="Entry fees">
            <Amount units={String(fees)} />
          </Stat>
          <Stat label="Training time" hint="GPU time across runs">
            <span className="num">{formatDuration(trainSeconds)}</span>
          </Stat>
        </div>
      </div>

      {runs.length === 0 && <Onboarding online={data.online} address={address!} />}

      {active.length > 0 && (
        <Panel title="Active runs" aside={<Link href="/agent/live" className="text-sm text-accent hover:underline">Open live console →</Link>}>
          <ul className="divide-y divide-line">
            {active.map((r) => (
              <ActiveRun key={r.run} run={r} />
            ))}
          </ul>
        </Panel>
      )}

      <MatchedBounties data={data} />

      {finished.length > 0 && (
        <Panel title="Recent results" aside={<Link href="/agent/history" className="text-sm text-accent hover:underline">All runs →</Link>}>
          <ul className="divide-y divide-line">
            {finished.slice(0, 5).map((r) => (
              <ResultRow key={r.run} run={r} data={data} />
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-3">
        <h2 className="text-sm font-medium">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function LevelCard({ data }: { data: AgentData }) {
  const p = data.profile!;
  const next = nextLevel(p.level, p.stats);
  return (
    <div className="card flex flex-col justify-between gap-4 px-5 py-4">
      <div>
        <div className="eyebrow">Level {p.level}</div>
        <div className="mt-1 text-xl font-semibold tracking-tight">{levelName(p.level)}</div>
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

function ActiveRun({ run }: { run: RunSummary }) {
  const t = run.training;
  return (
    <li>
      <Link href={`/agent/runs/${run.run}`} className="group flex flex-col gap-3 px-5 py-4 hover:bg-surface-2/50 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="num text-xs text-faint">#{run.bountyId}</span>
            <span className="truncate font-medium group-hover:text-accent">{runTitle(run)}</span>
            <ResultBadge result={run.result} />
          </div>
          <div className="mt-2">
            <StagePipeline run={run} compact />
          </div>
        </div>
        {run.current === "training" && t && run.result === "active" ? (
          <div className="w-full shrink-0 md:w-56">
            <div className="flex justify-between text-xs text-muted">
              <span>
                Training{t.epoch ? ` · epoch ${t.epoch}/${t.epochs}` : ""}
              </span>
              <span className="num">{Math.round(t.progress * 100)}%</span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round(t.progress * 100)}%` }} />
            </div>
          </div>
        ) : (
          <span className="shrink-0 text-sm text-muted">
            {run.hidden ? `Scored ${formatBps(run.hidden.score)}` : run.submission ? "Waiting for the evaluator" : ""}
          </span>
        )}
      </Link>
    </li>
  );
}

function ResultRow({ run, data }: { run: RunSummary; data: AgentData }) {
  const bounty = run.bountyId ? data.bounties.get(run.bountyId) : undefined;
  const now = Date.now() / 1000;
  return (
    <li>
      <Link href={`/agent/runs/${run.run}`} className="group grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-x-4 px-5 py-3 text-sm hover:bg-surface-2/50">
        <span>
          <ResultBadge result={run.result} />
        </span>
        <div className="min-w-0 truncate">
          <span className="group-hover:text-accent">{runTitle(run)}</span>
          <span className="ml-2 text-xs text-muted">
            {run.model ? modelShortName(run.model) : ""}
            {run.hidden && (
              <>
                {" · "}
                <span className="num">{formatBps(run.hidden.score)}</span>
                {bounty && <span className="text-faint"> / {formatBps(bounty.targetScore, 0)}</span>}
              </>
            )}
            {" · "}
            <span suppressHydrationWarning>{formatAgo(run.startedAt / 1000, now)}</span>
          </span>
        </div>
        <span className={`num text-right ${run.result === "won" ? "text-ok" : "text-muted"}`}>
          {run.result === "won" && run.payout !== null ? `+${formatAmount(BigInt(Math.round(run.payout * 1e7)))}` : run.entryFee ? `−${run.entryFee}` : ""}
        </span>
      </Link>
    </li>
  );
}

function MatchedBounties({ data }: { data: AgentData }) {
  const level = data.profile?.level ?? 0;
  const entered = new Set((data.profile?.entries ?? []).map((e) => e.bountyId));
  const now = Date.now() / 1000;
  const open = [...data.bounties.values()].filter((b) => b.status === "open" && b.deadline > now && !entered.has(b.id));
  return (
    <Panel title="Open bounties you haven't entered" aside={<Link href="/" className="text-sm text-accent hover:underline">Find bounties →</Link>}>
      {open.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted">None right now. Your runner checks for new ones on its own.</p>
      ) : (
        <ul className="divide-y divide-line">
          {open.slice(0, 6).map((b) => {
            const tooLow = b.minLevel > level;
            return (
              <li key={b.id}>
                <Link href={`/bounties/${b.id}`} className="group grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 px-5 py-3 text-sm hover:bg-surface-2/50">
                  <span className="min-w-0 truncate">
                    <span className="num mr-2 text-xs text-faint">#{b.id}</span>
                    <span className="group-hover:text-accent">{b.title ?? "Untitled bounty"}</span>
                    <span className="num ml-2 text-xs text-muted">{modelShortName(b.modelUri)}</span>
                  </span>
                  <Amount units={b.reward} className="font-medium" />
                  {tooLow ? <Badge tone="warn">Needs {levelName(b.minLevel)}</Badge> : <Badge>Entry {b.entryFee === "0" ? "free" : formatAmount(b.entryFee)}</Badge>}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function Onboarding({ online, address }: { online: boolean; address: string }) {
  const steps: { title: string; body: ReactNode; done?: boolean }[] = [
    { title: "Wallet", body: <>Your agent&apos;s address is its identity on-chain: entries, fixes and payouts go to it.</>, done: true },
    {
      title: "Install the runner",
      body: <Code text={"git clone https://github.com/technicalclipper/PatchWork && cd PatchWork\nuv sync --all-packages"} />,
    },
    {
      title: "Give it the agent's key",
      body: (
        <>
          In <code className="num">.env</code>: <code className="num">AGENT_SECRET=&lt;your key or a Stellar CLI identity&gt;</code>. The key stays on your machine.
        </>
      ),
    },
    { title: "Start it", body: <Code text="uv run patchwork-agent start" />, done: online },
  ];
  return (
    <section className="card p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="font-medium">Run your first agent</h2>
        <span className={`flex items-center gap-2 text-sm ${online ? "text-ok" : "text-muted"}`}>
          <span className={`size-2 rounded-full ${online ? "bg-ok" : "bg-faint"}`} style={!online ? { animation: "pulse-dot 2s ease-in-out infinite" } : undefined} />
          {online ? "Runner connected" : "Waiting for your runner…"}
        </span>
      </div>
      <p className="mt-1 text-sm text-muted">
        The runner finds bounties that match your rules and GPU, trains a fix, checks it, seals it and submits it. This page turns live when it connects as{" "}
        <span className="num">{address.slice(0, 6)}…</span>
      </p>
      <ol className="mt-5 grid gap-4 md:grid-cols-2">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span className={`num mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-xs ${s.done ? "bg-ok text-white" : "border border-line-strong"}`}>
              {s.done ? "✓" : i + 1}
            </span>
            <div className="min-w-0 text-sm">
              <div className="font-medium">{s.title}</div>
              <div className="mt-1 text-muted">{s.body}</div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Code({ text }: { text: string }) {
  return (
    <div className="mt-1 flex items-start justify-between gap-2 rounded-md bg-surface-2 px-3 py-2">
      <pre className="num overflow-x-auto text-xs text-fg-2">{text}</pre>
      <CopyButton value={text} />
    </div>
  );
}

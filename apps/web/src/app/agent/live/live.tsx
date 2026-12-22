"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AgentBar, AgentError, AgentGate, ResultBadge, StagePipeline, useAgentAddress, useAgentData } from "@/components/agent";
import { Console } from "@/components/console";
import { Amount } from "@/components/ui";
import { formatBps } from "@/lib/format";
import { formatDuration, runEvents, type RunSummary, runTitle } from "@/lib/runs";

export function LiveConsole() {
  return (
    <AgentGate title="Connect to watch your agent">
      <LiveBody />
    </AgentGate>
  );
}

function LiveBody() {
  const { address } = useAgentAddress();
  const data = useAgentData(address);
  const [picked, setPicked] = useState<string | null>(null);
  // The run to show: the one picked, else the newest still going, else the newest.
  const run = useMemo(
    () => data.runs.find((r) => r.run === picked) ?? data.runs.find((r) => r.result === "active") ?? data.runs[0] ?? null,
    [data.runs, picked],
  );
  const showAll = picked === "*";
  // A run's own events, plus the chain lines the indexer added for its bounty.
  const events = useMemo(() => {
    if (showAll || !run) return data.events;
    return runEvents(data.events, run);
  }, [data.events, run, showAll]);
  const bounty = run?.bountyId ? data.bounties.get(run.bountyId) : undefined;

  return (
    <div className="flex flex-col gap-5">
      <AgentBar data={data} />
      <AgentError data={data} />
      {data.runs.length > 0 && (
        <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0" role="tablist" aria-label="Runs">
          {data.runs.slice(0, 6).map((r) => (
            <button
              key={r.run}
              type="button"
              role="tab"
              aria-selected={!showAll && run?.run === r.run}
              onClick={() => setPicked(r.run)}
              className={`flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-sm whitespace-nowrap transition-colors ${
                !showAll && run?.run === r.run ? "border-line-strong bg-surface font-medium" : "border-transparent text-muted hover:text-fg"
              }`}
            >
              {r.result === "active" && <span className="size-1.5 rounded-full bg-accent" style={{ animation: "pulse-dot 1.4s ease-in-out infinite" }} />}
              {r.bountyId ? `#${r.bountyId}` : r.run}
              <span className="max-w-40 truncate text-xs text-faint">{r.title ?? ""}</span>
            </button>
          ))}
          <button
            type="button"
            role="tab"
            aria-selected={showAll}
            onClick={() => setPicked("*")}
            className={`h-8 shrink-0 rounded-md border px-3 text-sm whitespace-nowrap ${showAll ? "border-line-strong bg-surface font-medium" : "border-transparent text-muted hover:text-fg"}`}
          >
            Everything
          </button>
        </div>
      )}
      <Console
        events={events}
        height="h-[calc(100dvh-22rem)] min-h-80"
        emptyText={data.online ? "Runner connected. Waiting for it to pick a bounty…" : "No events yet. Start your runner: uv run patchwork-agent start"}
        header={
          run && !showAll ? (
            <RunHeader run={run} reward={bounty?.reward} target={bounty?.targetScore} gpu={data.gpu} live={data.connected} />
          ) : (
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">All activity</span>
              <LiveDot live={data.connected} />
            </div>
          )
        }
      />
    </div>
  );
}

function LiveDot({ live }: { live: boolean }) {
  return (
    <span className={`flex items-center gap-1.5 text-xs font-semibold tracking-wide ${live ? "text-term-chain" : "text-term-muted"}`}>
      <span className={`size-1.5 rounded-full ${live ? "bg-term-chain" : "bg-term-muted"}`} style={live ? { animation: "pulse-dot 2s ease-in-out infinite" } : undefined} />
      {live ? "LIVE" : "RECONNECTING"}
    </span>
  );
}

function RunHeader({ run, reward, target, gpu, live }: { run: RunSummary; reward?: string; target?: number; gpu: string | null; live: boolean }) {
  const t = run.training;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <Link href={`/agent/runs/${run.run}`} className="truncate font-medium text-term-fg hover:underline">
            {runTitle(run)}
          </Link>
          <span className="text-term-muted">
            {run.model && <span className="font-mono">{run.model}</span>}
            {reward && (
              <>
                {" · "}
                <Amount units={reward} /> bounty
              </>
            )}
            {target !== undefined && ` · target ${formatBps(target)}`}
          </span>
          <ResultBadge result={run.result} />
        </div>
        <LiveDot live={live} />
      </div>
      <div className="[&_span]:!text-term-fg [&_.text-faint]:!text-term-muted">
        <StagePipeline run={run} />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs text-term-muted">
        {gpu && <span>GPU {gpu}</span>}
        {t && (
          <span>
            Training {Math.round(t.progress * 100)}%{t.loss.length > 0 && ` · loss ${t.loss.at(-1)!.toFixed(3)}`} · {formatDuration(t.seconds)}
          </span>
        )}
        {run.entryFee !== null && <span>Entry fee {run.entryFee}</span>}
        {run.strategy && <span>Strategy {run.strategy}</span>}
      </div>
    </div>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { AgentBar, AgentError, AgentGate, loadFailed, ResultBadge, useAgentAddress, useAgentData } from "@/components/agent";
import { EmptyState } from "@/components/ui";
import { formatAmount, formatBps, formatDate, modelShortName } from "@/lib/format";
import { formatDuration, type RunResult, runTitle } from "@/lib/runs";

const FILTERS: { key: string; label: string; match: (r: RunResult) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "won", label: "Won", match: (r) => r === "won" },
  { key: "lost", label: "Lost", match: (r) => r === "lost" },
  { key: "rejected", label: "Rejected", match: (r) => r === "rejected" || r === "below-target" },
  { key: "other", label: "Skipped or failed", match: (r) => r === "skipped" || r === "failed" || r === "stopped" },
  { key: "open", label: "In progress", match: (r) => r === "active" || r === "waiting" },
];

export function History() {
  return (
    <AgentGate title="Connect to see your runs">
      <HistoryBody />
    </AgentGate>
  );
}

function HistoryBody() {
  const { address } = useAgentAddress();
  const data = useAgentData(address);
  const router = useRouter();
  const [filter, setFilter] = useState("all");
  const runs = useMemo(() => data.runs.filter((r) => r.bountyId !== null), [data.runs]);
  const shown = runs.filter((r) => FILTERS.find((f) => f.key === filter)!.match(r.result));

  return (
    <div className="flex flex-col gap-6">
      <AgentBar data={data} />
      <AgentError data={data} />
      {!loadFailed(data) && (<>
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter by result">
        {FILTERS.map((f) => {
          const count = runs.filter((r) => f.match(r.result)).length;
          return (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`h-8 rounded-md border px-3 text-sm transition-colors ${filter === f.key ? "border-line-strong bg-surface font-medium" : "border-transparent text-muted hover:text-fg"}`}
            >
              {f.label} <span className="num text-xs text-faint">{count}</span>
            </button>
          );
        })}
      </div>
      {!data.loaded ? (
        <div className="h-48 animate-pulse rounded-lg bg-surface-2" />
      ) : shown.length === 0 ? (
        <EmptyState title={runs.length ? "No runs match" : "No runs yet"}>{runs.length ? "Try another filter." : "Runs show up here once your runner takes a bounty."}</EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="border-b border-line text-left text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium">Started</th>
                <th className="px-2 py-2.5 font-medium">Bounty</th>
                <th className="px-2 py-2.5 font-medium">Strategy</th>
                <th className="px-2 py-2.5 text-right font-medium">Score / target</th>
                <th className="px-2 py-2.5 font-medium">Result</th>
                <th className="px-2 py-2.5 text-right font-medium">Paid / earned</th>
                <th className="px-4 py-2.5 text-right font-medium">Training</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((r) => {
                const b = r.bountyId ? data.bounties.get(r.bountyId) : undefined;
                const score = r.hidden?.score ?? r.selfCheck.heldout?.score ?? null;
                return (
                  <tr
                    key={r.run}
                    onClick={() => router.push(`/agent/runs/${r.run}`)}
                    className="cursor-pointer hover:bg-surface-2/50"
                  >
                    <td className="px-4 py-3 whitespace-nowrap text-muted" title={formatDate(r.startedAt / 1000)} suppressHydrationWarning>
                      {new Date(r.startedAt).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </td>
                    <td className="max-w-64 px-2 py-3">
                      <a href={`/agent/runs/${r.run}`} className="block truncate hover:text-accent" onClick={(e) => e.stopPropagation()}>
                        <span className="num text-xs text-faint">#{r.bountyId}</span> {runTitle(r)}
                      </a>
                      {r.model && <div className="num truncate text-xs text-muted">{modelShortName(r.model)}</div>}
                    </td>
                    <td className="num px-2 py-3 text-xs whitespace-nowrap text-fg-2">{r.strategy ?? "—"}</td>
                    <td className="num px-2 py-3 text-right whitespace-nowrap">
                      {score === null ? (
                        <span className="text-faint">—</span>
                      ) : (
                        <span title={r.hidden ? "Hidden test (evaluator)" : "Self-check estimate"}>
                          {formatBps(score)}
                          {!r.hidden && <span className="text-faint">*</span>}
                        </span>
                      )}
                      {b && <span className="text-faint"> / {formatBps(b.targetScore, 0)}</span>}
                    </td>
                    <td className="px-2 py-3">
                      <ResultBadge result={r.result} />
                    </td>
                    <td className="num px-2 py-3 text-right whitespace-nowrap">
                      {r.result === "won" && r.payout !== null ? <span className="text-ok">+{formatAmount(BigInt(Math.round(r.payout * 1e7)))}</span> : null}
                      {r.entryFee ? <span className="ml-2 text-muted">−{r.entryFee}</span> : null}
                      {!r.entryFee && r.result !== "won" && <span className="text-faint">—</span>}
                    </td>
                    <td className="num px-4 py-3 text-right text-muted">{formatDuration(r.training?.seconds ?? null)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="border-t border-line px-4 py-2.5 text-xs text-muted">* the agent&apos;s own self-check estimate; the hidden-test score replaces it once the evaluator posts one.</p>
        </div>
      )}
      </>)}
    </div>
  );
}

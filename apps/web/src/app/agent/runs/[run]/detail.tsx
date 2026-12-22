"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AgentError, AgentGate, loadFailed, CandidateChart, LossChart, ResultBadge, StagePipeline, useAgentAddress, useAgentData } from "@/components/agent";
import { Console } from "@/components/console";
import { Amount, EmptyState, Hash } from "@/components/ui";
import { formatBps, formatDate } from "@/lib/format";
import { explainResult, formatDuration, runEvents, runTitle } from "@/lib/runs";

export function RunDetail({ run: runId }: { run: string }) {
  return (
    <AgentGate title="Connect to see this run">
      <Body runId={runId} />
    </AgentGate>
  );
}

function Body({ runId }: { runId: string }) {
  const { address } = useAgentAddress();
  const data = useAgentData(address);
  const run = data.runs.find((r) => r.run === runId);
  if (!data.loaded && !data.error) return <div className="h-64 animate-pulse rounded-lg bg-surface-2" />;
  if (loadFailed(data)) return <AgentError data={data} />;
  if (!run) {
    return (
      <EmptyState title="Run not found" action={<Link href="/agent/history" className="text-sm text-accent hover:underline">All runs</Link>}>
        This agent has no run called <span className="num">{runId}</span>.
      </EmptyState>
    );
  }
  const bounty = run.bountyId ? data.bounties.get(run.bountyId) : undefined;
  const events = runEvents(data.events, run);
  const target = run.hidden?.target ?? bounty?.targetScore ?? run.selfCheck.heldout?.target ?? null;
  const search = run.method === "prompt_search";
  const regLimit = run.selfCheck.regression?.limit ?? bounty?.maxRegression ?? null;

  return (
    <div className="flex flex-col gap-8">
      <AgentError data={data} />
      <header>
        <nav className="text-sm text-muted" aria-label="Breadcrumb">
          <Link href="/agent/history" className="hover:text-fg">
            History
          </Link>
          <span className="mx-1.5 text-faint">/</span>
          <span className="num text-fg-2">{run.run}</span>
        </nav>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{runTitle(run)}</h1>
          <ResultBadge result={run.result} />
        </div>
        <p className="mt-1.5 text-sm text-muted">
          {run.bountyId && (
            <Link href={`/bounties/${run.bountyId}`} className="hover:text-fg">
              Bounty #{run.bountyId}
            </Link>
          )}
          {run.model && <span className="num"> · {run.model}</span>}
          {run.strategy && (
            <>
              {" "}
              · strategy <span className="num">{run.strategy}</span>
            </>
          )}{" "}
          · started {formatDate(run.startedAt / 1000)}
        </p>
        <p className={`mt-4 max-w-3xl rounded-md border px-4 py-3 text-sm ${run.result === "won" ? "border-ok/30 bg-ok-soft" : run.result === "lost" || run.result === "rejected" || run.result === "below-target" || run.result === "failed" ? "border-line bg-surface-2" : "border-line bg-surface"}`}>
          {explainResult(run, bounty)}
        </p>
        <div className="mt-5">
          <StagePipeline run={run} />
        </div>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ScoreCard label="Self-check (held out)" value={run.selfCheck.heldout?.score} target={target} hint={run.selfCheck.heldout?.total ? `${run.selfCheck.heldout.total} examples the agent kept back` : undefined} />
        <ScoreCard label="Public examples" value={run.selfCheck.public?.score} target={target} hint={run.selfCheck.public?.total ? `${run.selfCheck.public.total} examples` : undefined} />
        <ScoreCard label="Hidden test (evaluator)" value={run.hidden?.score} target={target} hint={run.hidden ? "Scored on-chain" : "Not scored yet"} strong />
        <div className="card px-5 py-4">
          <div className="eyebrow">General knowledge</div>
          {run.selfCheck.regression || run.hidden?.regression != null ? (
            <>
              <div className="num mt-1.5 text-lg font-medium">
                {(() => {
                  const drop = run.hidden?.regression ?? run.selfCheck.regression?.drop ?? 0;
                  const ok = regLimit === null || drop <= regLimit;
                  return <span className={ok ? "text-ok" : "text-bad"}>{drop <= 0 ? "no drop" : `−${formatBps(drop)}`}</span>;
                })()}
              </div>
              <div className="mt-0.5 text-xs text-muted">
                {run.selfCheck.regression && (
                  <>
                    MMLU {formatBps(run.selfCheck.regression.base)} → {formatBps(run.selfCheck.regression.score)} ·{" "}
                  </>
                )}
                limit {regLimit !== null ? formatBps(regLimit) : "—"}
              </div>
            </>
          ) : (
            <div className="mt-1.5 text-lg text-faint">—</div>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="card p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium">{search ? "Prompt search" : "Training loss"}</h2>
            {run.training && search && (
              <span className="num text-xs text-muted">
                {run.training.candidates.length} candidates · best {((run.training.best ?? 0) / 100).toFixed(1)}% · {formatDuration(run.training.seconds)}
              </span>
            )}
            {run.training && !search && (
              <span className="num text-xs text-muted">
                {run.training.steps ?? "?"} steps · {run.training.epochs ?? "?"} epochs · {formatDuration(run.training.seconds)}
                {run.training.loss.length > 0 && ` · final ${run.training.loss.at(-1)!.toFixed(3)}`}
                {run.training.preference !== null && ` · prefers the right answer ${Math.round(run.training.preference * 100)}%`}
              </span>
            )}
          </div>
          <div className="mt-4">
            {!run.training ? (
              <p className="text-sm text-muted">This run did not train.</p>
            ) : search ? (
              <CandidateChart candidates={run.training.candidates} target={target} />
            ) : (
              <LossChart values={run.training.loss} steps={run.training.steps} />
            )}
          </div>
        </section>
        <section className="card flex flex-col gap-2.5 p-5 text-sm">
          <h2 className="mb-1 text-sm font-medium">Receipt</h2>
          <Row label="Entry fee">{run.entryFee !== null ? <span className="num">{run.entryFee}</span> : "—"}</Row>
          {run.entryTx && (
            <Row label="Entry tx">
              <Hash value={run.entryTx} kind="tx" />
            </Row>
          )}
          {run.submission?.fixHash && (
            <Row label="Fix hash">
              <Hash value={run.submission.fixHash} link={false} />
            </Row>
          )}
          {run.submission?.tx && (
            <Row label="Submit tx">
              <Hash value={run.submission.tx} kind="tx" />
            </Row>
          )}
          {run.submission?.id != null && <Row label="Submission">#{run.submission.id}</Row>}
          <Row label="Payout">
            {run.result === "won" && bounty ? <Amount units={bounty.reward} className="text-ok" /> : run.payout !== null ? <span className="num text-ok">{run.payout}</span> : "—"}
          </Row>
        </section>
      </div>

      <section>
        <h2 className="mb-3 text-sm font-medium">Full log</h2>
        <Console events={events} height="h-[28rem]" emptyText="No events." />
      </section>
    </div>
  );
}

function ScoreCard({ label, value, target, hint, strong }: { label: string; value: number | undefined; target: number | null; hint?: string; strong?: boolean }) {
  const passed = value !== undefined && target !== null ? value >= target : null;
  return (
    <div className={`card px-5 py-4 ${strong ? "ring-1 ring-accent/20" : ""}`}>
      <div className="eyebrow">{label}</div>
      <div className="num mt-1.5 text-lg font-medium">
        {value === undefined ? <span className="text-faint">—</span> : <span className={passed === false ? "text-bad" : passed ? "text-ok" : ""}>{formatBps(value)}</span>}
        {value !== undefined && target !== null && <span className="text-sm font-normal text-faint"> / {formatBps(target)}</span>}
      </div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="text-right text-fg-2">{children}</span>
    </div>
  );
}

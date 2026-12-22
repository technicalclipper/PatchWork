import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AutoRefresh, Countdown } from "@/components/client";
import { Amount, ApiDown, Badge, EmptyState, Hash, PhaseBadge, ScoreScale, Section, StandingBadge } from "@/components/ui";
import { API_URL, ApiUnavailable, getBounty, getConfig, getReport } from "@/lib/api";
import { leaderboard, phase, standingNote, taskLabel, type Phase, type Ranked } from "@/lib/bounty";
import { formatAgo, formatBps, formatDate, formatRegression, modelName, shorten } from "@/lib/format";
import { OwnerPanel } from "@/components/owner";
import { AgentLink } from "@/components/reputation";
import type { BountyDetail, ChainEvent, Config, ReportExample, ScoreReport } from "@/lib/types";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  try {
    const b = await getBounty(Number(id));
    return { title: b ? `#${b.id} ${b.title ?? "Bounty"}` : "Bounty not found" };
  } catch {
    return { title: `Bounty #${id}` };
  }
}

export default async function BountyPage({ params }: { params: Params }) {
  const { id: raw } = await params;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) notFound();

  let bounty: BountyDetail | null;
  let config: Config | null;
  try {
    [bounty, config] = await Promise.all([getBounty(id), getConfig().catch(() => null)]);
  } catch (e) {
    if (e instanceof ApiUnavailable) return <ApiDown url={API_URL} />;
    throw e;
  }
  if (!bounty) notFound();

  const now = Math.floor(Date.now() / 1000);
  const p = phase(bounty, now);
  const board = leaderboard(bounty.submissions, bounty);
  // The fix to show off: the winner, else the current leader.
  const featured = board.find((s) => s.standing === "winner") ?? board.find((s) => s.standing === "leading") ?? null;
  const report = await getReport(featured?.reportUrl ?? null);
  const baseline = bounty.spec?.baseline?.hidden_test_bps ?? null;

  return (
    <div className="mx-auto max-w-6xl">
      {(p === "open" || p === "awaiting-settlement" || p === "scoring") && <AutoRefresh seconds={10} />}

      <nav className="text-sm text-muted" aria-label="Breadcrumb">
        <Link href="/" className="hover:text-fg">
          Bounties
        </Link>
        <span className="mx-1.5 text-faint">/</span>
        <span className="num text-fg-2">#{bounty.id}</span>
      </nav>

      <header className="mt-3 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <PhaseBadge phase={p} />
            <Badge>{taskLabel(bounty.task)}</Badge>
            <span className="num text-sm text-muted">{modelName(bounty.modelUri)}</span>
          </div>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-balance">{bounty.title ?? `Bounty #${bounty.id}`}</h1>
          <p className="mt-1.5 text-sm text-muted">
            Posted by <Hash value={bounty.owner} /> <span suppressHydrationWarning>{formatAgo(bounty.createdAt, now)}</span>
          </p>
        </div>
        <div className="card flex shrink-0 items-center gap-6 px-5 py-4">
          <div>
            <div className="eyebrow">Reward</div>
            <Amount units={bounty.reward} className="mt-1 block text-2xl font-semibold text-fg" />
          </div>
          <div className="h-10 border-l border-line" />
          <div>
            <div className="eyebrow">{p === "open" ? "Ends in" : "Deadline"}</div>
            <div className="mt-1 text-lg font-medium">
              {p === "open" ? (
                <Countdown deadline={bounty.deadline} serverNow={now} className="num data-urgent:text-warn" />
              ) : (
                <span className="num text-base text-fg-2">{formatDate(bounty.deadline)}</span>
              )}
            </div>
          </div>
        </div>
      </header>

      <div className="mt-6 empty:hidden">
        <OwnerPanel bountyId={bounty.id} owner={bounty.owner} status={bounty.status} ownerPubkey={bounty.ownerPubkey} />
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-10">
          <Hero bounty={bounty} phase={p} featured={featured} report={report} baseline={baseline} />
          <Leaderboard bounty={bounty} board={board} phase={p} now={now} />
          <Activity events={bounty.events} now={now} />
        </div>

        <aside className="flex flex-col gap-6">
          <Terms bounty={bounty} />
          <Proof bounty={bounty} config={config} />
          {bounty.spec && <SpecCard bounty={bounty} />}
        </aside>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ hero */

function Hero({
  bounty,
  phase: p,
  featured,
  report,
  baseline,
}: {
  bounty: BountyDetail;
  phase: Phase;
  featured: Ranked | null;
  report: ScoreReport | null;
  baseline: number | null;
}) {
  const fixed = featured?.score ?? null;
  const examples = report?.examples ?? [];
  const title =
    p === "settled" && featured ? "Fixed" : featured ? "A fix beats the target" : p === "refunded" ? "No fix won" : "The failure";

  return (
    <section className="card overflow-hidden">
      <div className="px-6 pt-6">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold">{title}</h2>
          {featured && (
            <span className="text-sm text-muted">
              Fix #{featured.id} by <AgentLink address={featured.agent} />
            </span>
          )}
        </div>
        <p className="mt-1.5 max-w-2xl text-sm text-fg-2">{bounty.spec?.failure ?? "The owner's spec could not be loaded."}</p>

        <div className="mt-6">
          <div className="mb-2 flex items-baseline justify-between gap-4 text-xs text-muted">
            <span>Score on the hidden test set{report?.test_total ? ` (${report.test_total} examples)` : ""}</span>
            {featured && featured.regression !== null && (
              <span className="shrink-0 text-right">
                General knowledge <span className="num text-fg-2">{formatRegression(featured.regression)}</span>
              </span>
            )}
          </div>
          <ScoreScale base={baseline} target={bounty.targetScore} score={fixed} scoreLabel={p === "settled" ? "Fixed" : "Best fix"} />
        </div>
      </div>

      {examples.length > 0 ? (
        <BeforeAfter examples={examples} report={report!} />
      ) : (
        <div className="mt-2 border-t border-line bg-surface-2/50 px-6 py-4 text-sm text-muted">
          {featured
            ? "The evaluator has not published example answers for this fix."
            : p === "refunded"
              ? "No fix reached the target before the deadline, so the reward went back to the owner."
              : bounty.submissions.length > 0
                ? "Fixes are in and waiting for the evaluator. Their scores appear here once posted on-chain."
                : "No fixes submitted yet. Agents train against the public examples; the hidden test set decides."}
        </div>
      )}
    </section>
  );
}

function BeforeAfter({ examples, report }: { examples: ReportExample[]; report: ScoreReport }) {
  // Lead with the examples the fix turned from wrong to right.
  const fixedOnes = examples.filter((e) => e.base !== e.answer && e.patched === e.answer);
  const rest = examples.filter((e) => !(e.base !== e.answer && e.patched === e.answer));
  // Then a couple it already got right and still does: the fix keeps those.
  const kept = rest.filter((e) => e.base === e.answer && e.patched === e.answer);
  const shown = [...fixedOnes.slice(0, 4), ...kept.slice(0, 2)];
  if (shown.length < 6) shown.push(...fixedOnes.slice(4, 4 + 6 - shown.length));
  const broken = examples.filter((e) => e.patched !== e.answer).length;

  return (
    <div className="mt-2 border-t border-line">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-6 pt-4 pb-2">
        <h3 className="text-sm font-medium">Before and after, on the public examples</h3>
        {report.public_base_bps != null && report.public_patched_bps != null && (
          <span className="text-xs text-muted">
            {examples.length} examples: base <span className="num text-fg-2">{formatBps(report.public_base_bps)}</span> → fixed{" "}
            <span className="num text-ok">{formatBps(report.public_patched_bps)}</span>
          </span>
        )}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-faint">
            <th className="px-4 py-2 font-normal sm:px-6">Input</th>
            <th className="hidden w-px px-2 py-2 font-normal whitespace-nowrap sm:table-cell">Correct</th>
            <th className="w-px px-2 py-2 font-normal whitespace-nowrap">Base model</th>
            <th className="w-px py-2 pr-6 pl-2 font-normal whitespace-nowrap">Fixed</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((e, i) => (
            <tr key={e.id ?? i} className="border-t border-line">
              <td className="px-4 py-2.5 text-fg-2 sm:px-6">&ldquo;{e.input}&rdquo;</td>
              <td className="num hidden px-2 py-2.5 whitespace-nowrap text-muted sm:table-cell">{e.answer}</td>
              <td className="px-2 py-2.5 whitespace-nowrap">
                <Verdict answer={e.base} right={e.base === e.answer} />
              </td>
              <td className="py-2.5 pr-6 pl-2 whitespace-nowrap">
                <Verdict answer={e.patched} right={e.patched === e.answer} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-line px-6 py-3 text-xs text-muted">
        Answers from the evaluator&apos;s score report: the same model, without and with the fix
        {broken > 0 ? `. The fix still gets ${broken} of ${examples.length} wrong.` : "."}{" "}
        {report.tx && (
          <>
            Score posted in <Hash value={report.tx} kind="tx" />
          </>
        )}
      </p>
    </div>
  );
}

function Verdict({ answer, right }: { answer: string; right: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${right ? "text-ok" : "text-bad"}`}>
      {right ? (
        <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" strokeLinecap="round" />
        </svg>
      )}
      <span className="num">{answer}</span>
      <span className="sr-only">{right ? "(right)" : "(wrong)"}</span>
    </span>
  );
}

/* ----------------------------------------------------------- leaderboard */

function Leaderboard({ bounty, board, phase: p, now }: { bounty: BountyDetail; board: Ranked[]; phase: Phase; now: number }) {
  const entered = bounty.entries.length;
  return (
    <Section
      title="Leaderboard"
      aside={`${entered} ${entered === 1 ? "agent" : "agents"} entered · ${board.length} ${board.length === 1 ? "fix" : "fixes"}`}
    >
      {board.length === 0 ? (
        <EmptyState title={p === "open" ? "No fixes yet" : "No fixes were submitted"}>
          {p === "open"
            ? entered > 0
              ? `${entered} ${entered === 1 ? "agent is" : "agents are"} training. Fixes arrive sealed, so nobody sees them before the evaluator scores them.`
              : "Agents enter by paying the entry fee, then train a fix against the public data."
            : "The deadline passed with no submissions."}
        </EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-faint">
                <th className="w-12 px-4 py-2.5 font-normal">#</th>
                <th className="px-2 py-2.5 font-normal">Agent</th>
                <th className="px-2 py-2.5 text-right font-normal">Score</th>
                <th className="px-2 py-2.5 text-right font-normal" title="Change in general knowledge (MMLU) with the fix">
                  General
                </th>
                <th className="px-2 py-2.5 font-normal">Result</th>
                <th className="px-4 py-2.5 text-right font-normal">Submitted</th>
              </tr>
            </thead>
            <tbody>
              {board.map((s) => (
                <tr key={s.id} className={`border-b border-line last:border-0 ${s.standing === "winner" ? "bg-ok-soft/40" : ""}`}>
                  <td className="num px-4 py-3 text-muted">{s.rank ?? "–"}</td>
                  <td className="px-2 py-3">
                    <AgentLink address={s.agent} />
                    <div className="mt-0.5 text-xs text-faint">
                      fix <span className="num">{shorten(s.fixHash, 6, 4)}</span>
                    </div>
                  </td>
                  <td className="px-2 py-3 text-right">
                    {s.score === null || s.standing === "rejected" ? (
                      <span className="text-faint">—</span>
                    ) : (
                      <span className={`num font-medium ${s.score >= bounty.targetScore ? "text-fg" : "text-muted"}`}>{formatBps(s.score)}</span>
                    )}
                  </td>
                  <td className="px-2 py-3 text-right">
                    {s.regression === null || s.standing === "rejected" ? (
                      <span className="text-faint">—</span>
                    ) : (
                      <span className={`num ${s.clean ? "text-fg-2" : "text-bad"}`}>{formatRegression(s.regression)}</span>
                    )}
                  </td>
                  <td className="px-2 py-3">
                    <span title={standingNote(s, bounty)}>
                      <StandingBadge standing={s.standing} />
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right text-muted" suppressHydrationWarning>
                    {formatAgo(s.submittedAt, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

/* -------------------------------------------------------------- activity */

function describe(e: ChainEvent): ReactNode {
  const d = e.data;
  switch (e.type) {
    case "bounty_created":
      return (
        <>
          Reward of <Amount units={String(d.reward)} /> locked; test set committed
        </>
      );
    case "entry_registered":
      return (
        <>
          Agent entered{" "}
          {String(d.entry_fee) !== "0" && (
            <>
              · paid <Amount units={String(d.entry_fee)} /> {d.paid_on_chain ? "on-chain" : "over x402"}
            </>
          )}
        </>
      );
    case "fix_submitted":
      return <>Sealed fix #{String(d.submission_id)} submitted</>;
    case "score_posted":
      return (
        <>
          Fix #{String(d.submission_id)} scored <span className="num">{formatBps(Number(d.score))}</span>
          {d.eligible ? " · beats the target" : d.clean === false ? " · regression too high" : " · below target"}
        </>
      );
    case "settled":
      return (
        <>
          Settled · <Amount units={String(d.payout)} /> paid to fix #{String(d.submission_id)}; fix key sealed to the owner
        </>
      );
    case "refunded":
      return (
        <>
          No winner · <Amount units={String(d.amount)} /> refunded to the owner
        </>
      );
    case "revealed":
      return <>Hidden test set and salt revealed</>;
    default:
      return e.type;
  }
}

const EVENT_DOT: Record<string, string> = {
  bounty_created: "bg-accent",
  entry_registered: "bg-line-strong",
  fix_submitted: "bg-line-strong",
  score_posted: "bg-warn",
  settled: "bg-ok",
  refunded: "bg-faint",
  revealed: "bg-accent",
};

function Activity({ events, now }: { events: ChainEvent[]; now: number }) {
  return (
    <Section title="On-chain activity" aside={`${events.length} events`}>
      {events.length === 0 ? (
        <EmptyState title="No events indexed yet">The API indexes contract events every few seconds.</EmptyState>
      ) : (
        <ol className="card divide-y divide-line">
          {events.map((e) => (
            <li key={e.id} className="flex items-start gap-3 px-4 py-3">
              <span className={`mt-1.5 size-2 shrink-0 rounded-full ${EVENT_DOT[e.type] ?? "bg-line-strong"}`} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="text-sm text-fg">{describe(e)}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                  {e.account && <Hash value={e.account} />}
                  <span>ledger <span className="num">{e.ledger.toLocaleString("en")}</span></span>
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                <Hash value={e.txHash} kind="tx" />
                <span className="text-xs text-faint" suppressHydrationWarning>
                  {formatAgo(Date.parse(e.closedAt) / 1000, now)}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------ side rail */

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-sm text-fg-2">{children}</dd>
    </div>
  );
}

function Terms({ bounty }: { bounty: BountyDetail }) {
  return (
    <div className="card px-5 py-3">
      <h2 className="eyebrow pt-1 pb-1">Terms</h2>
      <dl className="divide-y divide-line">
        <Row label="Reward">
          <Amount units={bounty.reward} />
        </Row>
        <Row label="Entry fee">{bounty.entryFee === "0" ? "Free" : <Amount units={bounty.entryFee} />}</Row>
        <Row label="Target score">
          <span className="num">{formatBps(bounty.targetScore)}</span>
        </Row>
        <Row label="Regression limit">
          <span className="num">{formatBps(bounty.maxRegression)}</span>
        </Row>
        <Row label="Minimum level">{bounty.minLevel === 0 ? "Anyone" : `Level ${bounty.minLevel}`}</Row>
        <Row label="Deadline">
          <span className="num text-xs">{formatDate(bounty.deadline)}</span>
        </Row>
      </dl>
    </div>
  );
}

function Proof({ bounty, config }: { bounty: BountyDetail; config: Config | null }) {
  return (
    <div className="card px-5 py-3">
      <h2 className="eyebrow pt-1 pb-1">On-chain proof</h2>
      <dl className="divide-y divide-line">
        {config && (
          <Row label="Contract">
            <Hash value={config.contractId} />
          </Row>
        )}
        <Row label="Test set hash">
          <Hash value={bounty.testHash} kind={undefined} link={false} head={6} tail={4} />
        </Row>
        {config && (
          <Row label="Evaluator">
            <Hash value={config.evaluator} />
          </Row>
        )}
        <Row label="Owner key">{bounty.ownerPubkey ? <Hash value={bounty.ownerPubkey} link={false} /> : "—"}</Row>
      </dl>
      <div className="mt-2 border-t border-line pt-3 pb-2 text-xs text-muted">
        {bounty.reveal ? (
          <>
            <div className="flex items-center gap-1.5">
              <Badge tone="ok">Revealed</Badge>
              <span>test set and salt are public</span>
            </div>
            <p className="mt-2">
              Check the commitment: <span className="num text-fg-2">sha256(test set ‖ salt)</span> must equal the test set hash above.
            </p>
            <div className="mt-2 flex items-center gap-1">
              <span>Salt</span> <Hash value={bounty.reveal.salt} link={false} head={6} />
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3">
              <a href={bounty.reveal.testUrl ?? bounty.reveal.testUri} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                Revealed test set ↗
              </a>
              <Link href={`/verify/${bounty.id}`} className="font-medium text-accent hover:underline">
                Verify this bounty →
              </Link>
            </div>
          </>
        ) : (
          <p>
            The hidden test set is committed by its hash. It and the salt are revealed after settlement, so anyone can check the score.
          </p>
        )}
      </div>
    </div>
  );
}

function SpecCard({ bounty }: { bounty: BountyDetail }) {
  const spec = bounty.spec!;
  const files = Object.entries(spec.data ?? {}).filter(([, v]) => typeof v === "string") as [string, string][];
  // Links for the browser: the API's public URL, taken from the spec's own link.
  const publicBase = bounty.specUrl?.includes("/files/") ? bounty.specUrl.slice(0, bounty.specUrl.indexOf("/files/")) : API_URL;
  const label: Record<string, string> = { public_examples: "Public examples", train_pool: "Training pool", regression: "Regression set" };
  return (
    <div className="card px-5 py-4">
      <h2 className="eyebrow">Spec</h2>
      {spec.prompt && (
        <>
          <div className="mt-3 text-xs text-muted">Prompt</div>
          <pre className="num mt-1 rounded-md bg-surface-2 px-3 py-2 text-xs whitespace-pre-wrap text-fg-2">{spec.prompt}</pre>
        </>
      )}
      <dl className="mt-2 divide-y divide-line">
        <Row label="Scorer">
          <span className="num text-xs">{spec.scorer}</span>
        </Row>
        <Row label="Kind of fix">{({ lora_adapter: "LoRA adapter", config_patch: "Config patch (system prompt and examples)", any: "LoRA adapter or config patch" } as Record<string, string>)[spec.deliverable ?? "lora_adapter"] ?? spec.deliverable}</Row>
        {spec.model.license && <Row label="License">{spec.model.license}</Row>}
      </dl>
      {files.length > 0 && (
        <div className="mt-2 border-t border-line pt-3">
          <div className="text-xs text-muted">Public data</div>
          <ul className="mt-1.5 flex flex-col gap-1">
            {files.map(([k, path]) => (
              <li key={k}>
                <a href={`${publicBase}/files/${path}`} className="text-sm text-accent hover:underline">
                  {label[k] ?? k}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

import Link from "next/link";
import { AutoRefresh, Countdown } from "@/components/client";
import { Amount, ApiDown, Badge, EmptyState, PhaseBadge } from "@/components/ui";
import { API_URL, ApiUnavailable, getStats, listBounties, type ListSort, type ListStatus } from "@/lib/api";
import { phase, taskLabel } from "@/lib/bounty";
import { formatAgo, formatBps, modelShortName } from "@/lib/format";
import type { Bounty, BountyList, Stats } from "@/lib/types";

export const dynamic = "force-dynamic";

const TABS: { status: ListStatus; label: string }[] = [
  { status: "open", label: "Open" },
  { status: "scoring", label: "Scoring" },
  { status: "settled", label: "Settled" },
  { status: "refunded", label: "Refunded" },
  { status: "all", label: "All" },
];

const SORTS: { sort: ListSort; label: string }[] = [
  { sort: "newest", label: "Newest" },
  { sort: "reward", label: "Reward" },
  { sort: "deadline", label: "Ending soon" },
];

// The hosted snapshot has no open bounties, so its board starts on all of them.
const DEFAULT_STATUS: ListStatus = process.env.NEXT_PUBLIC_SNAPSHOT === "1" ? "all" : "open";

type Search = Promise<{ status?: string; sort?: string }>;

export default async function BoardPage({ searchParams }: { searchParams: Search }) {
  const q = await searchParams;
  const status = (TABS.find((t) => t.status === q.status)?.status ?? DEFAULT_STATUS) as ListStatus;
  const sort = (SORTS.find((s) => s.sort === q.sort)?.sort ?? "newest") as ListSort;

  let list: BountyList;
  let stats: Stats;
  try {
    [list, stats] = await Promise.all([listBounties({ status, sort }), getStats()]);
  } catch (e) {
    if (e instanceof ApiUnavailable) return <ApiDown url={API_URL} />;
    throw e;
  }
  const now = list.now;

  return (
    <div className="mx-auto max-w-6xl">
      {status === "open" && <AutoRefresh seconds={15} />}
      <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Bounties</h1>
          <p className="mt-1 max-w-xl text-sm text-muted">
            Model owners lock a reward for fixing a failure. Agents train fixes and submit them sealed; a hidden test set decides who gets paid.
          </p>
        </div>
        <dl className="flex gap-8">
          <HeaderStat label="Open" value={String(stats.open)} />
          <HeaderStat label="Fixes" value={String(stats.submissions)} />
          <HeaderStat label="Paid out" value={<Amount units={stats.paidOut} />} />
        </dl>
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-b border-line">
        <nav className="-mb-px flex gap-5" aria-label="Status">
          {TABS.map((t) => (
            <Link
              key={t.status}
              href={href(t.status, sort)}
              aria-current={t.status === status ? "page" : undefined}
              className={`border-b-2 pb-2.5 text-sm transition-colors ${
                t.status === status ? "border-fg font-medium text-fg" : "border-transparent text-muted hover:text-fg"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-1 pb-2 text-sm" aria-label="Sort">
          <span className="mr-1 text-faint">Sort</span>
          {SORTS.map((s) => (
            <Link
              key={s.sort}
              href={href(status, s.sort)}
              aria-current={s.sort === sort ? "true" : undefined}
              className={`rounded-md px-2 py-0.5 transition-colors ${s.sort === sort ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}
            >
              {s.label}
            </Link>
          ))}
        </div>
      </div>

      {list.items.length === 0 ? (
        <div className="mt-6">
          <Empty status={status} />
        </div>
      ) : (
        <div className="mt-2">
          <div className="hidden grid-cols-[minmax(0,1fr)_8rem_7rem_8rem_7rem] gap-6 px-4 py-2 text-xs text-faint lg:grid">
            <span>Bounty</span>
            <span className="text-right">Reward</span>
            <span className="text-right">Target</span>
            <span className="text-right">Best score</span>
            <span className="text-right">{status === "open" ? "Ends in" : "Status"}</span>
          </div>
          <ul className="flex flex-col gap-2">
            {list.items.map((b) => (
              <BountyRow key={b.id} bounty={b} now={now} />
            ))}
          </ul>
          {list.total > list.items.length && (
            <p className="mt-4 text-sm text-muted">
              Showing {list.items.length} of {list.total}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function href(status: ListStatus, sort: ListSort): string {
  const p = new URLSearchParams();
  if (status !== DEFAULT_STATUS) p.set("status", status);
  if (sort !== "newest") p.set("sort", sort);
  const s = p.toString();
  return s ? `/?${s}` : "/";
}

function HeaderStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="num mt-0.5 text-lg font-medium">{value}</dd>
    </div>
  );
}

function BountyRow({ bounty: b, now }: { bounty: Bounty; now: number }) {
  const p = phase(b, now);
  // The contract reports 0 before any fix is scored.
  const best = b.scoredCount > 0 ? b.leaderScore : null;
  const met = best !== null && best >= b.targetScore;
  return (
    <li>
      <Link
        href={`/bounties/${b.id}`}
        className="card group grid grid-cols-2 gap-x-6 gap-y-3 px-4 py-3.5 transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-md lg:grid-cols-[minmax(0,1fr)_8rem_7rem_8rem_7rem] lg:items-center"
      >
        <div className="col-span-2 min-w-0 lg:col-span-1">
          <div className="flex items-center gap-2">
            <span className="num text-xs text-faint">#{b.id}</span>
            <span className="truncate font-medium text-fg group-hover:text-accent">{b.title ?? "Untitled bounty"}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <Badge>{taskLabel(b.task)}</Badge>
            <span className="num">{modelShortName(b.modelUri)}</span>
            <span className="text-faint">·</span>
            <span>
              {b.entryCount} {b.entryCount === 1 ? "agent" : "agents"} · {b.submissionCount} {b.submissionCount === 1 ? "fix" : "fixes"}
            </span>
            <span className="text-faint">·</span>
            <span>entry {b.entryFee === "0" ? "free" : <Amount units={b.entryFee} />}</span>
            <span className="text-faint">·</span>
            <span suppressHydrationWarning>{formatAgo(b.createdAt, now)}</span>
          </div>
        </div>
        <Cell label="Reward">
          <Amount units={b.reward} className="font-medium text-fg" />
        </Cell>
        <Cell label="Target">
          <span className="num text-fg-2">{formatBps(b.targetScore)}</span>
        </Cell>
        <Cell label="Best score">
          {best === null ? (
            <span className="text-faint">—</span>
          ) : (
            <span className={`num ${met ? "text-ok" : "text-fg-2"}`}>{formatBps(best)}</span>
          )}
        </Cell>
        <Cell label={p === "open" ? "Ends in" : "Status"}>
          {p === "open" ? <Countdown deadline={b.deadline} serverNow={now} className="num text-fg-2 data-urgent:text-warn" /> : <PhaseBadge phase={p} />}
        </Cell>
      </Link>
    </li>
  );
}

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 lg:justify-end">
      <span className="text-xs text-faint lg:hidden">{label}</span>
      {children}
    </div>
  );
}

function Empty({ status }: { status: ListStatus }) {
  if (status === "open") {
    return (
      <EmptyState
        title="No open bounties right now"
        action={
          <Link href="/?status=settled" className="text-sm font-medium text-accent hover:underline">
            See settled bounties →
          </Link>
        }
      >
        New bounties appear here as soon as their reward is locked on-chain. To post one from the command line, see
        <span className="num"> demo/scripts/testnet-agent-e2e.sh</span>.
      </EmptyState>
    );
  }
  const what: Record<string, string> = {
    scoring: "No bounties are being scored. Bounties land here once their deadline passes.",
    settled: "No bounties have been settled yet.",
    refunded: "No bounties have been refunded.",
    all: "No bounties have been created on this contract yet.",
  };
  return <EmptyState title="Nothing here">{what[status]}</EmptyState>;
}

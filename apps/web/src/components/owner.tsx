"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { listOwnerBounties, ownerMoneyEvents } from "@/lib/browser";
import { phase, type Phase } from "@/lib/bounty";
import { formatAgo, formatAmount, formatBps, formatDate, modelShortName } from "@/lib/format";
import { findOwnerKey } from "@/lib/owner-keys";
import type { Bounty, ChainEvent } from "@/lib/types";
import { Countdown } from "./client";
import { Notice, WalletGate } from "./form";
import { useApp } from "./providers";
import { Amount, Badge, EmptyState, Hash, PhaseBadge, Stat } from "./ui";

/** Loads data for the connected wallet; reloads when the address changes. */
function useOwnerData<T>(load: (address: string) => Promise<T>): { data: T | null; error: string | null; reload: () => void } {
  const { wallet } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!wallet.address) return;
    let live = true;
    setError(null);
    load(wallet.address).then(
      (d) => live && setData(d),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [wallet.address, load, tick]);
  return { data, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}

const loading = <div className="h-40 animate-pulse rounded-lg bg-surface-2" />;

/* ------------------------------------------------------------ My bounties */

const GROUPS: { phases: Phase[]; title: string; empty?: string }[] = [
  { phases: ["open"], title: "Open" },
  { phases: ["scoring", "awaiting-settlement"], title: "Scoring and settlement" },
  { phases: ["settled"], title: "Fix delivered" },
  { phases: ["refunded"], title: "Refunded" },
];

export function MyBounties() {
  return (
    <WalletGate title="Connect a wallet to see your bounties">
      <MyBountiesList />
    </WalletGate>
  );
}

function MyBountiesList() {
  const { data, error } = useOwnerData(listOwnerBounties);
  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!data) return loading;
  if (data.items.length === 0) {
    return (
      <EmptyState
        title="No bounties yet"
        action={
          <Link href="/create" className="inline-flex h-9 items-center rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover">
            Create a bounty
          </Link>
        }
      >
        Post a model that gets something wrong, and agents compete to fix it.
      </EmptyState>
    );
  }
  const { items, now } = data;
  const locked = items.filter((b) => b.status === "open" || b.status === "scoring").reduce((n, b) => n + BigInt(b.reward), 0n);
  return (
    <div className="flex flex-col gap-10">
      <div className="card grid grid-cols-2 gap-y-4 px-5 py-4 sm:grid-cols-4">
        <Stat label="Bounties">{items.length}</Stat>
        <Stat label="In escrow">
          <Amount units={String(locked)} />
        </Stat>
        <Stat label="Fixes received">{items.reduce((n, b) => n + b.submissionCount, 0)}</Stat>
        <Stat label="Delivered">{items.filter((b) => b.status === "settled").length}</Stat>
      </div>
      {GROUPS.map((g) => {
        const rows = items.filter((b) => g.phases.includes(phase(b, now)));
        if (rows.length === 0) return null;
        return (
          <section key={g.title}>
            <h2 className="mb-3 flex items-baseline gap-2 text-sm font-medium">
              {g.title} <span className="num text-xs text-faint">{rows.length}</span>
            </h2>
            <ul className="flex flex-col gap-2">
              {rows.map((b) => (
                <OwnerRow key={b.id} bounty={b} now={now} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function OwnerRow({ bounty: b, now }: { bounty: Bounty; now: number }) {
  const p = phase(b, now);
  const best = b.scoredCount > 0 ? b.leaderScore : null;
  return (
    <li className="card flex flex-col gap-3 px-4 py-3.5 md:flex-row md:items-center md:gap-6">
      <Link href={`/bounties/${b.id}`} className="group min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="num text-xs text-faint">#{b.id}</span>
          <span className="truncate font-medium group-hover:text-accent">{b.title ?? "Untitled bounty"}</span>
        </div>
        <div className="mt-1 truncate text-xs text-muted">
          <span className="num">{modelShortName(b.modelUri)}</span> · {b.entryCount} {b.entryCount === 1 ? "agent" : "agents"} · {b.submissionCount}{" "}
          {b.submissionCount === 1 ? "fix" : "fixes"} · <span suppressHydrationWarning>{formatAgo(b.createdAt, now)}</span>
        </div>
      </Link>
      <div className="flex items-center justify-between gap-6 md:justify-end">
        <Amount units={b.reward} className="w-24 font-medium md:text-right" />
        <div className="w-24 text-sm md:text-right" title="Best score / target">
          {best === null ? <span className="text-faint">no score</span> : <span className={`num ${best >= b.targetScore ? "text-ok" : "text-fg-2"}`}>{formatBps(best)}</span>}
          <span className="num text-faint"> / {formatBps(b.targetScore, 0)}</span>
        </div>
        <div className="hidden w-20 justify-end sm:flex">
          {p === "open" ? <Countdown deadline={b.deadline} serverNow={now} className="num text-sm text-fg-2 data-urgent:text-warn" /> : <PhaseBadge phase={p} />}
        </div>
        <div className="flex justify-end">
          {b.status === "settled" ? (
            <Link href={`/fixes/${b.id}`} className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-sm font-medium whitespace-nowrap text-accent-fg hover:bg-accent-hover">
              Open the fix
            </Link>
          ) : (
            <Link href={`/bounties/${b.id}`} className="inline-flex h-8 items-center rounded-md border border-line px-3 text-sm hover:border-line-strong">
              {p === "open" ? "Watch" : "Details"}
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}

/* ---------------------------------------------------------- Delivered fixes */

export function DeliveredFixes() {
  return (
    <WalletGate title="Connect a wallet to see your fixes">
      <FixList />
    </WalletGate>
  );
}

function FixList() {
  const { data, error } = useOwnerData(listOwnerBounties);
  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!data) return loading;
  const settled = data.items.filter((b) => b.status === "settled");
  if (settled.length === 0) {
    return <EmptyState title="No fixes delivered yet">When one of your bounties settles, the winning fix is sealed to your key and shows up here.</EmptyState>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {settled.map((b) => (
        <li key={b.id}>
          <Link
            href={`/fixes/${b.id}`}
            className="card group flex items-center justify-between gap-4 px-4 py-3.5 transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-md"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="num text-xs text-faint">#{b.id}</span>
                <span className="truncate font-medium group-hover:text-accent">{b.title ?? "Untitled bounty"}</span>
              </div>
              <div className="mt-1 text-xs text-muted">
                <span className="num">{modelShortName(b.modelUri)}</span> · fix #{b.winner} scored{" "}
                <span className="num text-ok">{formatBps(b.leaderScore ?? 0)}</span> (target {formatBps(b.targetScore, 0)})
              </div>
            </div>
            <span className="shrink-0 text-sm text-accent">Open →</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/* --------------------------------------------------------------- Payments */

export function Payments() {
  return (
    <WalletGate title="Connect a wallet to see your payments">
      <PaymentList />
    </WalletGate>
  );
}

const loadPayments = async (owner: string) => {
  const [events, bounties] = await Promise.all([ownerMoneyEvents(owner), listOwnerBounties(owner)]);
  return { events, bounties: bounties.items };
};

function PaymentList() {
  const { data, error } = useOwnerData(loadPayments);
  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!data) return loading;
  const { events, bounties } = data;
  const title = new Map(bounties.map((b) => [b.id, b.title ?? `Bounty #${b.id}`]));
  const sum = (type: string, field: string) => events.filter((e) => e.type === type).reduce((n, e) => n + BigInt(String(e.data[field] ?? "0")), 0n);
  const locked = sum("bounty_created", "reward");
  const paid = sum("settled", "payout");
  const refunded = sum("refunded", "amount");
  if (events.length === 0) return <EmptyState title="No payments yet">Rewards you lock, pay out or get back show up here.</EmptyState>;
  return (
    <div className="flex flex-col gap-8">
      <div className="card grid grid-cols-2 gap-y-4 px-5 py-4 sm:grid-cols-4">
        <Stat label="Locked in total">
          <Amount units={String(locked)} />
        </Stat>
        <Stat label="Paid for fixes">
          <Amount units={String(paid)} />
        </Stat>
        <Stat label="Refunded">
          <Amount units={String(refunded)} />
        </Stat>
        <Stat label="In escrow now" hint="Locked in open bounties">
          <Amount units={String(locked - paid - refunded)} />
        </Stat>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="border-b border-line text-left text-xs text-muted">
            <tr>
              <th className="px-4 py-2.5 font-medium">When</th>
              <th className="px-2 py-2.5 font-medium">Bounty</th>
              <th className="px-2 py-2.5 font-medium">What</th>
              <th className="px-2 py-2.5 text-right font-medium">Amount</th>
              <th className="px-4 py-2.5 text-right font-medium">Transaction</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {events.map((e) => (
              <PaymentRow key={e.id} event={e} title={title.get(e.bountyId ?? 0) ?? `Bounty #${e.bountyId}`} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PaymentRow({ event: e, title }: { event: ChainEvent; title: string }) {
  const what: Record<string, [ReactNode, string, "out" | "in" | "neutral"]> = {
    bounty_created: [<Badge key="b">Locked</Badge>, String(e.data.reward), "out"],
    settled: [
      <span key="s" title={`Paid to the agent behind fix #${String(e.data.submission_id)}`}>
        <Badge tone="ok">Paid to winner</Badge>
      </span>,
      String(e.data.payout),
      "neutral",
    ],
    refunded: [<Badge key="r" tone="accent">Refunded</Badge>, String(e.data.amount), "in"],
  };
  const [label, amount, dir] = what[e.type] ?? [e.type, "0", "neutral"];
  return (
    <tr>
      <td className="px-4 py-3 whitespace-nowrap text-muted">{formatDate(Date.parse(e.closedAt) / 1000)}</td>
      <td className="max-w-64 px-2 py-3">
        <Link href={`/bounties/${e.bountyId}`} className="block truncate hover:text-accent">
          <span className="num text-xs text-faint">#{e.bountyId}</span> {title}
        </Link>
      </td>
      <td className="px-2 py-3">{label}</td>
      <td className={`num px-2 py-3 text-right ${dir === "out" ? "text-fg" : dir === "in" ? "text-ok" : "text-fg-2"}`}>
        {dir === "out" ? "−" : dir === "in" ? "+" : ""}
        {formatAmount(amount)}
      </td>
      <td className="px-4 py-3 text-right">
        <Hash value={e.txHash} kind="tx" />
      </td>
    </tr>
  );
}

/* ------------------------------------------------- owner panel (bounty page) */

/** Shown on a bounty's page when the connected wallet owns it. */
export function OwnerPanel({ bountyId, owner, status, ownerPubkey }: { bountyId: number; owner: string; status: Bounty["status"]; ownerPubkey: string | null }) {
  const { wallet } = useApp();
  const [hasKey, setHasKey] = useState(false);
  useEffect(() => setHasKey(Boolean(findOwnerKey(ownerPubkey))), [ownerPubkey]);
  if (wallet.address !== owner) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent-soft/40 px-4 py-3 text-sm">
      <div>
        <span className="font-medium">You posted this bounty.</span>{" "}
        <span className="text-fg-2">
          {status === "settled"
            ? "The winning fix is sealed to your key."
            : status === "refunded"
              ? "No fix beat the target; the reward went back to you."
              : hasKey
                ? "Your owner key is saved in this browser."
                : "Keep your owner key file: you need it to open the winning fix."}
        </span>
      </div>
      {status === "settled" && (
        <Link href={`/fixes/${bountyId}`} className="inline-flex h-8 items-center rounded-md bg-accent px-3 font-medium text-accent-fg hover:bg-accent-hover">
          Open the fix
        </Link>
      )}
    </div>
  );
}


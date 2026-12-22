import type { Metadata } from "next";
import Link from "next/link";
import { Amount, ApiDown, Badge, EmptyState } from "@/components/ui";
import { ApiUnavailable, listBounties } from "@/lib/api";
import type { Bounty } from "@/lib/types";

export const metadata: Metadata = { title: "Verify" };
export const dynamic = "force-dynamic";

export default async function Page() {
  let items: Bounty[];
  try {
    const [settled, refunded] = await Promise.all([listBounties({ status: "settled", limit: 100 }), listBounties({ status: "refunded", limit: 100 })]);
    items = [...settled.items, ...refunded.items].sort((a, b) => b.id - a.id);
  } catch (e) {
    if (e instanceof ApiUnavailable) return <ApiDown url={e.url} />;
    throw e;
  }
  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-2xl font-semibold tracking-tight">Verify</h1>
      <p className="mt-1 mb-6 max-w-2xl text-sm text-muted">
        Check any finished bounty yourself. Your browser reads the contract directly, downloads the revealed test set and checks it against
        the commitment the owner made when the bounty was created, then checks the winner against the posted scores. Nothing here relies on
        Patchwork&apos;s servers being honest.
      </p>
      {items.length === 0 ? (
        <EmptyState title="Nothing finished yet">Bounties appear here once they settle or refund.</EmptyState>
      ) : (
        <ul className="card divide-y divide-line">
          {items.map((b) => (
            <li key={b.id}>
              <Link href={`/verify/${b.id}`} className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-5 py-3 text-sm hover:bg-surface-2/50">
                <div className="min-w-0">
                  <div className="truncate group-hover:text-accent">
                    <span className="num text-xs text-faint">#{b.id}</span> {b.title ?? "Untitled bounty"}
                  </div>
                  <div className="mt-0.5 text-xs text-muted">
                    <Amount units={b.reward} /> · {b.submissionCount} {b.submissionCount === 1 ? "fix" : "fixes"}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Badge tone={b.status === "settled" ? "ok" : "neutral"}>{b.status === "settled" ? "Settled" : "Refunded"}</Badge>
                  <span className="text-xs text-accent">Verify →</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

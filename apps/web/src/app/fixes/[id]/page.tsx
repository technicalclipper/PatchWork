import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ApiDown, Hash, ScoreScale } from "@/components/ui";
import { API_URL, ApiUnavailable, getBounty, getReport } from "@/lib/api";
import { formatBps, formatRegression, modelName } from "@/lib/format";
import type { BountyDetail } from "@/lib/types";
import { FixOpener } from "./opener";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  return { title: `Fix for bounty #${id}` };
}

export default async function FixPage({ params }: { params: Params }) {
  const { id: raw } = await params;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) notFound();
  let bounty: BountyDetail | null;
  try {
    bounty = await getBounty(id);
  } catch (e) {
    if (e instanceof ApiUnavailable) return <ApiDown url={API_URL} />;
    throw e;
  }
  if (!bounty) notFound();

  const winner = bounty.submissions.find((s) => s.id === bounty.winner) ?? null;
  const report = await getReport(winner?.reportUrl ?? null);
  const model = modelName(bounty.modelUri);
  const baseline = bounty.spec?.baseline?.hidden_test_bps ?? null;

  return (
    <div className="mx-auto max-w-5xl">
      <nav className="text-sm text-muted" aria-label="Breadcrumb">
        <Link href="/fixes" className="hover:text-fg">
          Delivered fixes
        </Link>
        <span className="mx-1.5 text-faint">/</span>
        <Link href={`/bounties/${bounty.id}`} className="num text-fg-2 hover:text-fg">
          #{bounty.id}
        </Link>
      </nav>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">{bounty.title ?? `Bounty #${bounty.id}`}</h1>

      {bounty.status !== "settled" || !winner || !bounty.ownerKey ? (
        <div className="card mt-8 p-6 text-sm text-muted">
          {bounty.status === "refunded"
            ? "No fix beat the target, so there is nothing to deliver: the reward went back to the owner."
            : "This bounty has not settled yet. When it does, the winning fix is sealed to the owner's key and can be opened here."}
        </div>
      ) : (
        <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="flex min-w-0 flex-col gap-8">
            <FixOpener
              bountyId={bounty.id}
              owner={bounty.owner}
              ownerPubkey={bounty.ownerPubkey ?? ""}
              sealedKey={bounty.ownerKey}
              blobUrl={winner.blobUrl}
              fixHash={winner.fixHash}
              model={model}
            />
          </div>
          <aside className="flex flex-col gap-6">
            <div className="card p-5">
              <div className="eyebrow">Hidden test score</div>
              <div className="mt-3">
                <ScoreScale base={baseline} target={bounty.targetScore} score={winner.score} passed />
              </div>
              <dl className="mt-5 flex flex-col gap-2 text-sm">
                <Row label="Target">{formatBps(bounty.targetScore)}</Row>
                <Row label="General knowledge">
                  {winner.regression === null ? "—" : formatRegression(winner.regression)}
                  <span className="text-faint"> (limit −{formatBps(bounty.maxRegression)})</span>
                </Row>
                {report?.public_base_bps != null && report.public_patched_bps != null && (
                  <Row label="Public examples">
                    {formatBps(report.public_base_bps)} → <span className="text-ok">{formatBps(report.public_patched_bps)}</span>
                  </Row>
                )}
                {report?.test_total != null && <Row label="Hidden examples">{report.test_total}</Row>}
              </dl>
            </div>
            <div className="card flex flex-col gap-2.5 p-5 text-sm">
              <div className="eyebrow mb-1">Proof</div>
              <Row label="Fix hash">
                <Hash value={winner.fixHash} link={false} />
              </Row>
              <Row label="Agent">
                <Hash value={winner.agent} />
              </Row>
              {report?.tx && (
                <Row label="Score tx">
                  <Hash value={report.tx} kind="tx" />
                </Row>
              )}
              {winner.reportUrl && (
                <a href={winner.reportUrl} target="_blank" rel="noreferrer" className="mt-1 text-accent hover:underline">
                  Full score report (JSON) ↗
                </a>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="num text-right text-fg-2">{children}</dd>
    </div>
  );
}

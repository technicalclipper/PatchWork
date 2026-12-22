"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/client";
import { Hash } from "@/components/ui";
import { getPublicConfig, PUBLIC_API_URL, type PublicConfig } from "@/lib/browser";
import { fromHex, testCommitment } from "@/lib/seal";
import { fetchPublic, readChain, runChecks, type ChainView, type Check } from "@/lib/verify";

type Step = { label: string; state: "running" | "done" | "failed" };

interface Result {
  cfg: PublicConfig;
  chain: ChainView;
  title: string | null;
  commitment: string | null;
  checks: Check[];
}

const MARK: Record<Check["state"], { icon: string; tone: string }> = {
  pass: { icon: "✓", tone: "bg-ok-soft text-ok" },
  fail: { icon: "✗", tone: "bg-bad-soft text-bad" },
  skip: { icon: "–", tone: "bg-surface-2 text-muted" },
};

export function Verifier({ id }: { id: number }) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSteps([]);
    setResult(null);
    setError(null);
    const step = async <T,>(label: string, work: () => Promise<T>): Promise<T> => {
      if (cancelled) throw new Error("cancelled");
      setSteps((s) => [...s, { label, state: "running" }]);
      try {
        const out = await work();
        if (!cancelled) setSteps((s) => s.map((x) => (x.label === label ? { ...x, state: "done" } : x)));
        return out;
      } catch (e) {
        if (!cancelled) setSteps((s) => s.map((x) => (x.label === label ? { ...x, state: "failed" } : x)));
        throw e;
      }
    };
    (async () => {
      const cfg = await step("Loading the network settings", getPublicConfig);
      const chain = await step("Reading the bounty, its fixes and the reveal from the contract", () => readChain(cfg, id));
      const spec = await step("Downloading the bounty's spec", async () => {
        try {
          return JSON.parse(new TextDecoder().decode(await fetchPublic(chain.bounty.specUri, PUBLIC_API_URL))) as Record<string, unknown> & {
            title?: string;
            task?: string;
            data?: Record<string, string>;
            hidden_test?: { examples?: number };
          };
        } catch {
          return null;
        }
      });
      let testText: string | null = null;
      let commitment: string | null = null;
      if (chain.reveal) {
        const reveal = chain.reveal;
        const bytes = await step("Downloading the revealed test set", async () => {
          try {
            return await fetchPublic(reveal.testUri, PUBLIC_API_URL);
          } catch {
            return null;
          }
        });
        if (bytes) {
          testText = new TextDecoder().decode(bytes);
          commitment = await step("Hashing it with the revealed salt", () => testCommitment(bytes, fromHex(reveal.salt)));
        }
      }
      const publicFiles: Record<string, string> = {};
      const data = spec?.data ?? {};
      if (testText !== null) {
        await step("Downloading the public examples and training pool", async () => {
          for (const name of ["public_examples", "train_pool"]) {
            const uri = data[name];
            if (uri) {
              try {
                publicFiles[name] = new TextDecoder().decode(await fetchPublic(uri, PUBLIC_API_URL));
              } catch {
                // compared only if it can be downloaded
              }
            }
          }
        });
      }
      const checks = runChecks({ bounty: chain.bounty, submissions: chain.submissions, reveal: chain.reveal, commitment, testText, spec, publicFiles });
      if (!cancelled) setResult({ cfg, chain, title: typeof spec?.title === "string" ? spec.title : null, commitment, checks });
    })().catch((e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const failed = result?.checks.filter((c) => c.state === "fail").length ?? 0;
  const passed = result?.checks.filter((c) => c.state === "pass").length ?? 0;
  const command = `uv run patchwork-evaluator audit ${id}${result?.chain.bounty.status === "Settled" ? " --owner-key owner.key" : ""}`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <nav className="text-xs text-muted">
          <Link href="/verify" className="hover:text-fg">
            Verify
          </Link>{" "}
          / bounty #{id}
        </nav>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{result?.title ?? `Bounty #${id}`}</h1>
        <p className="mt-1 text-sm text-muted">
          Checked in this browser from the contract and the published files.{" "}
          <Link href={`/bounties/${id}`} className="text-accent hover:underline">
            Bounty page
          </Link>
        </p>
      </div>

      {result && (
        <div className={`rounded-md border px-4 py-3 text-sm ${failed ? "border-bad/30 bg-bad-soft" : "border-ok/30 bg-ok-soft"}`}>
          {failed ? (
            <span className="font-medium text-bad">
              {failed} {failed === 1 ? "check" : "checks"} failed.
            </span>
          ) : (
            <span className="font-medium text-ok">All {passed} checks passed: the result matches what was committed on-chain.</span>
          )}
        </div>
      )}

      <section className="card">
        <h2 className="border-b border-line px-5 py-3 text-sm font-medium">Checks</h2>
        {result ? (
          <ol className="divide-y divide-line">
            {result.checks.map((c) => (
              <li key={c.id} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-3 px-5 py-3">
                <span className={`flex size-6 items-center justify-center rounded-full text-xs font-semibold ${MARK[c.state].tone}`} aria-label={c.state}>
                  {MARK[c.state].icon}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-medium">{c.title}</div>
                  <div className="mt-0.5 text-xs break-words text-muted">{c.detail}</div>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <ol className="flex flex-col gap-2 px-5 py-4 text-sm">
            {steps.map((s, i) => (
              <li key={`${i}-${s.label}`} className="flex items-center gap-2.5">
                <span
                  className={`size-2 rounded-full ${s.state === "done" ? "bg-ok" : s.state === "failed" ? "bg-bad" : "bg-accent"}`}
                  style={s.state === "running" ? { animation: "pulse-dot 1.2s ease-in-out infinite" } : undefined}
                />
                <span className={s.state === "running" ? "text-fg" : "text-muted"}>{s.label}</span>
              </li>
            ))}
            {error && <li className="text-bad">{error}</li>}
          </ol>
        )}
      </section>

      {result && (
        <section className="card flex flex-col gap-3 p-5 text-sm">
          <h2 className="font-medium">What was compared</h2>
          <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
            <dt className="text-muted">Contract</dt>
            <dd>
              <Hash value={result.cfg.contractId} kind="contract" />
            </dd>
            <dt className="text-muted">Committed hash</dt>
            <dd className="num break-all">{result.chain.bounty.testHash}</dd>
            <dt className="text-muted">Recomputed</dt>
            <dd className="num break-all">{result.commitment ?? "—"}</dd>
            {result.chain.reveal && (
              <>
                <dt className="text-muted">Salt</dt>
                <dd className="num break-all">{result.chain.reveal.salt}</dd>
                <dt className="text-muted">Test set</dt>
                <dd className="break-all">
                  <a href={result.chain.reveal.testUri} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                    {result.chain.reveal.testUri}
                  </a>
                </dd>
              </>
            )}
            <dt className="text-muted">Posted scores</dt>
            <dd className="num">
              {result.chain.submissions.length
                ? result.chain.submissions.map((s) => `#${s.id} ${s.score === null ? "unscored" : `${(s.score / 100).toFixed(2)}%`}`).join(" · ")
                : "none"}
            </dd>
          </dl>
        </section>
      )}

      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-sm font-medium">Re-run the scores yourself</h2>
          <CopyButton value={command} label="Copy" />
        </div>
        <pre className="num overflow-x-auto bg-surface-2 px-5 py-4 text-xs text-fg-2">{command}</pre>
        <p className="border-t border-line px-5 py-3 text-xs text-muted">
          Runs the same checks, then re-scores the base model on the revealed test set with the evaluator&apos;s own scorer (float32,
          deterministic). With the owner&apos;s key it also opens the winning fix, checks it against its on-chain hash and re-scores it: the
          score and regression must match the chain to the basis point. Needs a GPU or a few minutes of CPU; no keys or funds otherwise.
        </p>
      </section>
    </div>
  );
}

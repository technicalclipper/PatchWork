import type { ReactNode } from "react";
import { EXPLORER_NETWORK, TOKEN_SYMBOL } from "@/lib/api";
import { PHASE_LABEL, STANDING_LABEL, type Phase, type Standing } from "@/lib/bounty";
import { explorerUrl, formatAmount, formatBps, shorten, stellarKind } from "@/lib/format";
import { CopyButton } from "./client";

type Tone = "neutral" | "accent" | "ok" | "bad" | "warn";

const TONE: Record<Tone, string> = {
  neutral: "bg-surface-2 text-fg-2",
  accent: "bg-accent-soft text-accent",
  ok: "bg-ok-soft text-ok",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
};

export function Badge({ tone = "neutral", children, dot }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={`inline-flex h-5 items-center gap-1.5 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap ${TONE[tone]}`}>
      {dot && <span className="size-1.5 rounded-full bg-current" style={{ animation: "pulse-dot 2s ease-in-out infinite" }} aria-hidden />}
      {children}
    </span>
  );
}

const PHASE_TONE: Record<Phase, Tone> = {
  open: "accent",
  scoring: "warn",
  "awaiting-settlement": "warn",
  settled: "ok",
  refunded: "neutral",
};

export function PhaseBadge({ phase }: { phase: Phase }) {
  return (
    <Badge tone={PHASE_TONE[phase]} dot={phase === "open"}>
      {PHASE_LABEL[phase]}
    </Badge>
  );
}

const STANDING_TONE: Record<Standing, Tone> = {
  winner: "ok",
  leading: "ok",
  eligible: "ok",
  "below-target": "neutral",
  regressed: "bad",
  rejected: "bad",
  awaiting: "warn",
};

export function StandingBadge({ standing }: { standing: Standing }) {
  return <Badge tone={STANDING_TONE[standing]}>{STANDING_LABEL[standing]}</Badge>;
}

/** A shortened ID in mono with copy and, for Stellar IDs, a Stellar Expert link. */
export function Hash({ value, head = 4, tail = 4, link = true, kind }: { value: string; head?: number; tail?: number; link?: boolean; kind?: "tx" | "account" | "contract" }) {
  const k = kind ?? stellarKind(value);
  const text = <span className="num text-sm">{shorten(value, head, tail)}</span>;
  return (
    <span className="inline-flex items-center gap-1 align-middle" title={value}>
      {link && k ? (
        <a
          href={explorerUrl(k, value, EXPLORER_NETWORK)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 text-fg-2 decoration-line-strong underline-offset-2 hover:text-accent hover:underline"
        >
          {text}
          <svg viewBox="0 0 16 16" className="size-3 opacity-60" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
            <path d="M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5 7 9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="sr-only">(opens Stellar Expert)</span>
        </a>
      ) : (
        <span className="text-fg-2">{text}</span>
      )}
      <CopyButton value={value} />
    </span>
  );
}

export function Amount({ units, symbol = true, className = "" }: { units: string; symbol?: boolean; className?: string }) {
  return (
    <span className={`num whitespace-nowrap ${className}`}>
      {formatAmount(units)}
      {symbol && <span className="ml-1 font-sans text-[0.8em] font-normal text-muted">{TOKEN_SYMBOL}</span>}
    </span>
  );
}

export function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className="mt-1.5 text-lg font-medium text-fg">{children}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-line-strong px-6 py-10">
      <div className="font-medium text-fg">{title}</div>
      {children && <div className="max-w-xl text-sm text-muted">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ApiDown({ url }: { url: string }) {
  return (
    <div className="card max-w-2xl p-6">
      <div className="flex items-center gap-2">
        <Badge tone="bad">Offline</Badge>
        <span className="font-medium">Can&apos;t reach the Patchwork API</span>
      </div>
      <p className="mt-2 text-sm text-muted">
        This page reads its data from <span className="num text-fg-2">{url}</span>. Start it from the repo root, then reload:
      </p>
      <pre className="num mt-3 rounded-md bg-surface-2 px-3 py-2 text-sm text-fg-2">npm run api</pre>
    </div>
  );
}

/**
 * The score scale: base model, target line and a fix's score on one 0–100%
 * axis. The base model's share is grey; the fix adds the coloured part on
 * top of it, growing past the target line. The fix's score sits above the
 * bar, the base and target below, so the labels never collide.
 */
export function ScoreScale({
  base,
  target,
  score,
  scoreLabel = "Fixed",
  passed,
}: {
  base: number | null;
  target: number;
  score: number | null;
  scoreLabel?: string;
  passed?: boolean;
}) {
  const pct = (bps: number) => `${Math.max(0, Math.min(100, bps / 100))}%`;
  const from = base !== null && score !== null ? Math.min(base, score) : 0;
  const ok = passed ?? (score !== null && score >= target);
  return (
    <div>
      <div className="relative h-9 text-xs">
        {score !== null && (
          <ScaleLabel at={pct(score)} align={score > 9200 ? "end" : score < 800 ? "start" : "center"}>
            <span className={ok ? "text-ok" : "text-bad"}>{scoreLabel}</span>
            <span className={`num text-sm font-semibold ${ok ? "text-ok" : "text-bad"}`}>{formatBps(score)}</span>
          </ScaleLabel>
        )}
      </div>
      <div className="relative mt-1 h-3 rounded-full bg-surface-2">
        {base !== null && <div className="absolute inset-y-0 left-0 rounded-l-full bg-line-strong" style={{ width: pct(base) }} />}
        {score !== null && (
          <div
            className={`absolute inset-y-0 rounded-r-full ${ok ? "bg-ok" : "bg-bad"} ${from === 0 ? "rounded-l-full" : ""}`}
            style={{
              left: pct(from),
              width: `calc(${pct(score)} - ${pct(from)})`,
              transformOrigin: "left",
              animation: "grow-x 1.2s cubic-bezier(.2,.7,.2,1) both",
            }}
          />
        )}
        <div className="absolute -inset-y-1.5 w-0 border-l-2 border-dashed border-fg" style={{ left: pct(target) }} aria-hidden />
      </div>
      <div className="relative mt-2 h-9 text-xs">
        {base !== null && (
          <ScaleLabel at={pct(base)} align={base < 1200 ? "start" : "center"}>
            <span className="text-muted">Base model</span>
            <span className="num text-fg-2">{formatBps(base)}</span>
          </ScaleLabel>
        )}
        <ScaleLabel at={pct(target)} align={target > 9200 ? "end" : "center"} strong>
          <span className="text-muted">Target</span>
          <span className="num text-fg">{formatBps(target)}</span>
        </ScaleLabel>
      </div>
    </div>
  );
}

function ScaleLabel({ at, align, strong, children }: { at: string; align: "start" | "center" | "end"; strong?: boolean; children: ReactNode }) {
  const shift = align === "center" ? "-translate-x-1/2 items-center" : align === "end" ? "-translate-x-full items-end" : "items-start";
  return (
    <div className={`absolute top-0 flex flex-col ${shift} ${strong ? "font-medium" : ""}`} style={{ left: at }}>
      {children}
    </div>
  );
}

export function Section({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="scroll-mt-20">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="text-base font-semibold text-fg">{title}</h2>
        {aside && <div className="text-sm text-muted">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

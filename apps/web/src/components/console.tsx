"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EXPLORER_NETWORK } from "@/lib/api";
import { explorerUrl, shorten } from "@/lib/format";
import { formatDuration, type LiveRow } from "@/lib/runs";
import { Sparkline } from "./agent";

type Filter = "all" | "think" | "train" | "eval" | "chain";
const FILTERS: { key: Filter; label: string; types: string[] }[] = [
  { key: "all", label: "All", types: [] },
  { key: "think", label: "Thinking", types: ["think", "status"] },
  { key: "train", label: "Training", types: ["act", "train"] },
  { key: "eval", label: "Eval", types: ["eval"] },
  { key: "chain", label: "Chain", types: ["chain"] },
];

const TAG: Record<string, { label: string; cls: string }> = {
  think: { label: "THINK", cls: "text-term-think" },
  act: { label: "ACT", cls: "text-term-act" },
  train: { label: "TRAIN", cls: "text-term-train" },
  eval: { label: "EVAL", cls: "text-term-eval" },
  chain: { label: "CHAIN", cls: "text-term-chain" },
  error: { label: "ERROR", cls: "text-term-error" },
  status: { label: "INFO", cls: "text-term-muted" },
};

/** A console line: one event, or a run of training events folded into one. */
type Line = { kind: "event"; event: LiveRow } | { kind: "train"; events: LiveRow[] };

function fold(events: LiveRow[]): Line[] {
  const out: Line[] = [];
  for (const e of events) {
    const last = out.at(-1);
    if (e.type === "train" && last?.kind === "train" && last.events[0]!.run === e.run) last.events.push(e);
    else if (e.type === "train") out.push({ kind: "train", events: [e] });
    else out.push({ kind: "event", event: e });
  }
  return out;
}

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false });
const pct = (bps: unknown) => `${(Number(bps) / 100).toFixed(1)}%`;

export function Console({
  events,
  header,
  height = "h-[32rem]",
  emptyText = "Waiting for the runner…",
}: {
  events: LiveRow[];
  header?: ReactNode;
  height?: string;
  emptyText?: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [follow, setFollow] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const types = FILTERS.find((f) => f.key === filter)!.types;
  const lines = useMemo(() => fold(types.length ? events.filter((e) => types.includes(e.type) || e.type === "error") : events), [events, types]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (follow && el) el.scrollTop = el.scrollHeight;
  }, [lines, follow]);

  // Scrolling up pauses follow; reaching the bottom resumes it.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      setFollow(atBottom);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div className="overflow-hidden rounded-lg border border-term-line bg-term-bg text-term-fg shadow-md">
      {header && <div className="border-b border-term-line px-4 py-3">{header}</div>}
      <div className="flex items-center justify-between gap-3 border-b border-term-line px-3 py-2">
        <div className="flex gap-1" role="tablist" aria-label="Filter events">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`h-7 rounded px-2.5 text-xs transition-colors ${filter === f.key ? "bg-white/10 text-term-fg" : "text-term-muted hover:text-term-fg"}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            setFollow((f) => !f);
            const el = scroller.current;
            if (!follow && el) el.scrollTop = el.scrollHeight;
          }}
          className="flex h-7 items-center gap-1.5 rounded px-2.5 text-xs text-term-muted hover:text-term-fg"
          aria-pressed={follow}
        >
          <span className={`size-1.5 rounded-full ${follow ? "bg-term-chain" : "bg-term-muted"}`} aria-hidden />
          {follow ? "Following" : "Paused"}
        </button>
      </div>
      <div ref={scroller} className={`${height} overflow-y-auto px-1 py-2 font-mono text-[12.5px] leading-relaxed`} aria-live="polite" aria-relevant="additions">
        {lines.length === 0 ? (
          <p className="px-3 py-6 text-term-muted">{emptyText}</p>
        ) : (
          lines.map((line) => (line.kind === "train" ? <TrainRow key={`t${line.events[0]!.id}`} events={line.events} /> : <EventRow key={line.event.id} e={line.event} />))
        )}
      </div>
    </div>
  );
}

function Row({ at, type, children }: { at: number; type: string; children: ReactNode }) {
  const tag = TAG[type] ?? { label: type.toUpperCase(), cls: "text-term-muted" };
  return (
    <div className="grid grid-cols-[4.5rem_3.5rem_minmax(0,1fr)] gap-x-2 rounded px-2 py-0.5 hover:bg-white/[0.03]">
      <span className="text-term-muted tabular-nums">{time(at)}</span>
      <span className={`font-semibold ${tag.cls}`}>{tag.label}</span>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

function TxLink({ tx }: { tx: string }) {
  return (
    <a href={explorerUrl("tx", tx, EXPLORER_NETWORK)} target="_blank" rel="noreferrer" className="text-term-muted underline decoration-term-line underline-offset-2 hover:text-term-fg">
      {shorten(tx, 4, 4)} ↗
    </a>
  );
}

function EventRow({ e }: { e: LiveRow }) {
  const d = e.data;
  const msg = typeof d.msg === "string" ? d.msg : "";
  const tx = typeof d.tx === "string" ? d.tx : null;
  let body: ReactNode = msg;
  if (e.type === "eval") body = evalText(d);
  if (e.type === "error") body = <span className="text-term-error">{msg}</span>;
  if (e.type === "status") body = <span className="text-term-muted">{msg}</span>;
  return (
    <Row at={e.at} type={e.type}>
      {body}
      {tx && (
        <>
          {" · "}
          <TxLink tx={tx} />
        </>
      )}
    </Row>
  );
}

function evalText(d: Record<string, unknown>): ReactNode {
  const set = String(d.set ?? "");
  const total = typeof d.total === "number" ? ` · ${d.total} examples` : "";
  if (set === "regression") {
    const ok = Number(d.drop ?? 0) <= Number(d.limit ?? 0);
    return (
      <>
        General knowledge {pct(d.score)} vs base {pct(d.base)} · drop {pct(d.drop)} (limit {pct(d.limit)}){" "}
        <span className={ok ? "text-term-chain" : "text-term-error"}>{ok ? "✓" : "✗"}</span>
        {total}
      </>
    );
  }
  const name = set === "heldout" ? "Self-check, held-out set" : set === "public" ? "Self-check, public examples" : set === "hidden" ? "Hidden test (evaluator)" : `Score on ${set}`;
  const passed = d.target !== undefined ? Number(d.score) >= Number(d.target) : null;
  return (
    <>
      {name}: <span className={passed === false ? "text-term-error" : "text-term-fg"}>{pct(d.score)}</span>
      {d.target !== undefined && <span className="text-term-muted"> (target {pct(d.target)})</span>}
      {d.eligible === true && <span className="text-term-chain"> · eligible</span>}
      {d.eligible === false && <span className="text-term-error"> · not eligible</span>}
      {total}
    </>
  );
}

/** Training events folded into one line that updates in place. */
function TrainRow({ events }: { events: LiveRow[] }) {
  const last = events.at(-1)!.data;
  const progress = Number(last.progress ?? 0);
  const losses = events.map((e) => Number(e.data.loss)).filter(Number.isFinite);
  // Prompt search reports the best candidate score so far instead of a loss.
  const bests = events.map((e) => Number(e.data.best)).filter(Number.isFinite);
  const pref = Number(last.pref);
  const done = progress >= 1;
  const blocks = 20;
  const filled = Math.round(progress * blocks);
  return (
    <Row at={events[0]!.at} type="train">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {last.epoch !== undefined && (
          <span>
            Epoch {String(last.epoch)}/{String(last.of)}
          </span>
        )}
        {last.step !== undefined && (
          <span className="text-term-muted">
            step {String(last.step)}/{String(last.steps)}
          </span>
        )}
        <span className="tabular-nums" aria-label={`${Math.round(progress * 100)} percent`}>
          <span className="text-term-train">{"█".repeat(filled)}</span>
          <span className="text-term-line">{"█".repeat(blocks - filled)}</span> {Math.round(progress * 100)}%
        </span>
        {losses.length > 0 && <span>loss {losses.at(-1)!.toFixed(3)}</span>}
        {Number.isFinite(pref) && <span className="text-term-muted">prefers the right answer {Math.round(pref * 100)}%</span>}
        {bests.length > 0 && (
          <span>
            best {(bests.at(-1)! / 100).toFixed(1)}%
            {typeof last.candidate === "string" && <span className="text-term-muted"> · tried {last.candidate}</span>}
          </span>
        )}
        <Sparkline values={losses.length ? losses : bests} className="h-4 w-24 text-term-train" />
        {!done && typeof last.eta_s === "number" && <span className="text-term-muted">ETA {formatDuration(last.eta_s)}</span>}
        {done && <span className="text-term-chain">✓ done</span>}
      </div>
    </Row>
  );
}

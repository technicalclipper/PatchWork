"use client";

import { StrKey } from "@stellar/stellar-sdk";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { agentEvents, allBounties, getAgent, liveWatchUrl, type AgentProfile } from "@/lib/browser";
import { RESULT_LABEL, STAGES, groupRuns, summarizeRun, withBounty, type LiveRow, type RunResult, type RunSummary, type StageState } from "@/lib/runs";
import type { Bounty } from "@/lib/types";
import { Button, Input, LoadError, Notice } from "./form";
import { useApp } from "./providers";
import { Badge, Hash } from "./ui";

/* ------------------------------------------------------- which agent to show */

const AGENT_KEY = "patchwork.agent";
const AGENT_EVENT = "patchwork:agent";

/**
 * The agent the trainer pages show: the connected wallet, unless another
 * address was chosen (a runner often signs with its own key, not the wallet).
 */
export function useAgentAddress(): { address: string | null; ready: boolean; fromWallet: boolean; setAgent: (a: string | null) => void } {
  const { wallet } = useApp();
  // undefined until read from the browser, so the wallet's address never flashes in first.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const read = () => setChosen(localStorage.getItem(AGENT_KEY));
    read();
    window.addEventListener(AGENT_EVENT, read);
    return () => window.removeEventListener(AGENT_EVENT, read);
  }, []);
  const setAgent = useCallback((a: string | null) => {
    if (a) localStorage.setItem(AGENT_KEY, a);
    else localStorage.removeItem(AGENT_KEY);
    window.dispatchEvent(new Event(AGENT_EVENT));
  }, []);
  const ready = chosen !== undefined;
  const address = ready ? (chosen ?? wallet.address) : null;
  return { address, ready, fromWallet: ready && !chosen && Boolean(wallet.address), setAgent };
}

export function AgentGate({ title, children }: { title: string; children: ReactNode }) {
  const { address, ready, setAgent } = useAgentAddress();
  const { wallet } = useApp();
  const [value, setValue] = useState("");
  if (!ready) return <div className="h-40 animate-pulse rounded-lg bg-surface-2" />;
  if (address) return <>{children}</>;
  const valid = StrKey.isValidEd25519PublicKey(value.trim());
  return (
    <div className="card max-w-xl p-6">
      <h2 className="font-medium">{title}</h2>
      <p className="mt-1.5 text-sm text-muted">Connect the wallet your agent uses, or enter the agent&apos;s address to follow it.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button onClick={() => void wallet.connect()} disabled={wallet.status === "connecting"}>
          {wallet.status === "connecting" ? "Connecting…" : "Connect wallet"}
        </Button>
      </div>
      <form
        className="mt-5 flex gap-2 border-t border-line pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) setAgent(value.trim());
        }}
      >
        <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="G… agent address" className="num" aria-label="Agent address" />
        <Button type="submit" variant="secondary" disabled={!valid}>
          Follow
        </Button>
      </form>
    </div>
  );
}

/** The agent being shown, its status and a way to switch. */
export function AgentBar({ data }: { data: AgentData }) {
  const { address, fromWallet, setAgent } = useAgentAddress();
  const { wallet } = useApp();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  if (!address) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
      <span className="flex items-center gap-2">
        <span
          className={`size-2 rounded-full ${data.online ? "bg-ok" : "bg-faint"}`}
          style={data.online ? { animation: "pulse-dot 2s ease-in-out infinite" } : undefined}
          aria-hidden
        />
        <span className="font-medium">{data.online ? "Runner online" : "Runner offline"}</span>
      </span>
      <span className="text-muted">
        Agent <Hash value={address} />
        {fromWallet && <span className="text-faint"> (your wallet)</span>}
      </span>
      {data.gpu && <span className="num text-muted">{data.gpu}</span>}
      {editing ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (StrKey.isValidEd25519PublicKey(value.trim())) {
              setAgent(value.trim());
              setEditing(false);
            }
          }}
        >
          <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="G… agent address" className="num h-8 w-80" aria-label="Agent address" />
          <Button type="submit" variant="secondary" className="h-8">
            Follow
          </Button>
          <Button variant="ghost" className="h-8" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <span className="flex gap-3 text-xs">
          {address && (
            <Link href={`/agents/${address}`} className="text-accent hover:underline">
              Public profile
            </Link>
          )}
          <button type="button" className="text-accent hover:underline" onClick={() => setEditing(true)}>
            Follow another agent
          </button>
          {!fromWallet && wallet.address && (
            <button type="button" className="text-accent hover:underline" onClick={() => setAgent(null)}>
              Use my wallet
            </button>
          )}
        </span>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- agent data */

export interface AgentData {
  profile: AgentProfile | null;
  events: LiveRow[];
  bounties: Map<number, Bounty>;
  runs: RunSummary[];
  online: boolean;
  /** The WebSocket to the relay is open. */
  connected: boolean;
  gpu: string | null;
  error: string | null;
  loaded: boolean;
}

/**
 * Loads an agent's profile, stored console events and the bounties it
 * touched, then follows the relay's WebSocket for new events and the
 * runner's presence.
 */
export function useAgentData(address: string | null): AgentData {
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [events, setEvents] = useState<LiveRow[]>([]);
  const [bounties, setBounties] = useState<Map<number, Bounty>>(new Map());
  const [online, setOnline] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The address being shown: answers for another (an earlier choice) are dropped.
  const current = useRef(address);
  current.current = address;

  const refresh = useCallback(async () => {
    if (!address) return;
    try {
      const [p, b] = await Promise.all([getAgent(address), allBounties()]);
      if (current.current !== address) return;
      setProfile(p);
      setOnline((o) => o || Boolean(p.online));
      setBounties(new Map(b.items.map((x) => [x.id, x])));
    } catch (e) {
      if (current.current === address) setError((e as Error).message);
    }
  }, [address]);

  useEffect(() => {
    if (!address) return;
    let live = true;
    setLoaded(false);
    setEvents([]);
    setProfile(null);
    setError(null);
    Promise.all([agentEvents(address), refresh()])
      .then(([ev]) => {
        if (!live) return;
        setEvents((cur) => merge(ev, cur));
        setLoaded(true);
      })
      .catch((e: Error) => live && setError(e.message));

    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      ws = new WebSocket(liveWatchUrl(address));
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (live) retry = setTimeout(connect, 3000);
      };
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as { type: string; online?: boolean; history?: LiveRow[]; event?: LiveRow };
        if (msg.type === "hello") {
          setOnline(Boolean(msg.online));
          setEvents((cur) => merge(cur, msg.history ?? []));
        } else if (msg.type === "presence") setOnline(Boolean(msg.online));
        else if (msg.type === "event" && msg.event) {
          const e = msg.event;
          setEvents((cur) => merge(cur, [e]));
          // Chain events change scores and payouts: re-read the profile and bounties.
          if (e.type === "chain" || (e.type === "eval" && e.data.set === "hidden")) void refresh();
        }
      };
    };
    connect();
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      live = false;
      clearTimeout(retry);
      clearInterval(tick);
      ws?.close();
    };
  }, [address, refresh]);

  const runs = useMemo(() => {
    const out: RunSummary[] = [];
    for (const [run, list] of groupRuns(events)) {
      const s = summarizeRun(run, list, now);
      out.push(address ? withBounty(s, s.bountyId ? bounties.get(s.bountyId) : null, address) : s);
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }, [events, bounties, now, address]);

  const gpu = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.type !== "status") continue;
      if (typeof e.data.gpu === "string") return `${e.data.gpu}${typeof e.data.vram_gb === "number" ? ` · ${Math.round(e.data.vram_gb)} GB` : ""}`;
      const m = / on (.+?) \((\d+) GB\)\./.exec(String(e.data.msg ?? ""));
      if (m) return `${m[1]} · ${m[2]} GB`;
    }
    return null;
  }, [events]);

  return { profile, events, bounties, runs, online, connected, gpu, error, loaded };
}

function merge(a: LiveRow[], b: LiveRow[]): LiveRow[] {
  const byId = new Map<number, LiveRow>();
  for (const e of a) byId.set(e.id, e);
  for (const e of b) byId.set(e.id, e);
  return [...byId.values()].sort((x, y) => x.id - y.id);
}

export function AgentError({ data }: { data: AgentData }) {
  if (!data.error) return null;
  return <LoadError message={data.error} />;
}

/** Nothing loaded and an error: show the error alone, not zeros or empty lists. */
export const loadFailed = (data: AgentData) => !!data.error && !data.profile && data.runs.length === 0;

/* ---------------------------------------------------------------- pieces */

const RESULT_TONE: Record<RunResult, "ok" | "bad" | "warn" | "accent" | "neutral"> = {
  active: "accent",
  waiting: "warn",
  won: "ok",
  lost: "neutral",
  rejected: "bad",
  "below-target": "bad",
  skipped: "neutral",
  failed: "bad",
  stopped: "neutral",
};

export function ResultBadge({ result }: { result: RunResult }) {
  return (
    <Badge tone={RESULT_TONE[result]} dot={result === "active"}>
      {RESULT_LABEL[result]}
    </Badge>
  );
}

const STAGE_STYLE: Record<StageState, string> = {
  done: "bg-ok text-white border-ok",
  active: "border-accent text-accent",
  failed: "bg-bad text-white border-bad",
  todo: "border-line-strong text-faint",
};

/** Entered → Downloaded → Training → Self-check → Sealed → Scored → Result. */
export function StagePipeline({ run, compact = false }: { run: RunSummary; compact?: boolean }) {
  return (
    <ol className={`flex flex-wrap items-center ${compact ? "gap-x-1.5 gap-y-1" : "gap-x-2 gap-y-1.5"}`} aria-label="Stages">
      {STAGES.map((st, i) => {
        const state = run.stages[st.key];
        const label = st.key === "settled" && (run.result === "won" || run.result === "lost") ? (run.result === "won" ? "Won" : "Lost") : st.label;
        return (
          <li key={st.key} className="flex items-center gap-1.5">
            {i > 0 && <span className={`h-px w-3 ${state === "todo" ? "bg-line" : "bg-line-strong"}`} aria-hidden />}
            <span
              className={`inline-flex size-4 items-center justify-center rounded-full border text-[9px] ${STAGE_STYLE[state]}`}
              style={state === "active" && run.result === "active" ? { animation: "pulse-dot 1.4s ease-in-out infinite" } : undefined}
              aria-hidden
            >
              {state === "done" ? "✓" : state === "failed" ? "!" : ""}
            </span>
            <span className={`text-xs ${state === "todo" ? "text-faint" : state === "failed" ? "text-bad" : state === "active" ? "font-medium text-fg" : "text-fg-2"}`}>
              {label}
              <span className="sr-only"> ({state})</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function Sparkline({ values, className = "h-5 w-24", stroke = "currentColor" }: { values: number[]; className?: string; stroke?: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${28 - ((v - min) / span) * 26}`).join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className={className} aria-hidden>
      <polyline points={pts} fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** Training loss over steps, with a light grid and the first and last values. */
export function LossChart({ values, steps }: { values: number[]; steps: number | null }) {
  if (values.length < 2) return <p className="text-sm text-muted">Not enough training steps to chart.</p>;
  const W = 600;
  const H = 180;
  const pad = { l: 46, r: 12, t: 10, b: 28 };
  const max = Math.max(...values) * 1.05;
  const x = (i: number) => pad.l + (i / (values.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ticks = [0, max / 2, max];
  const path = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Loss from ${values[0]!.toFixed(3)} to ${values.at(-1)!.toFixed(3)}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth="1" />
          <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" className="fill-faint text-[13px]">
            {t.toFixed(2)}
          </text>
        </g>
      ))}
      <path d={`${path} L${x(values.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} className="fill-accent/10" />
      <path d={path} fill="none" className="stroke-accent" strokeWidth="2" strokeLinejoin="round" />
      <circle cx={x(values.length - 1)} cy={y(values.at(-1)!)} r="3" className="fill-accent" />
      <text x={pad.l} y={H - 6} className="fill-faint text-[13px]">
        step 1
      </text>
      <text x={W - pad.r} y={H - 6} textAnchor="end" className="fill-faint text-[13px]">
        {steps ? `step ${steps}` : "end"}
      </text>
    </svg>
  );
}

/** Prompt search: each candidate's score on the search set, best highlighted, with the target. */
export function CandidateChart({ candidates, target }: { candidates: { label: string; score: number }[]; target: number | null }) {
  if (candidates.length === 0) return <p className="text-sm text-muted">No candidates scored.</p>;
  const best = Math.max(...candidates.map((c) => c.score));
  const bestIndex = candidates.findIndex((c, i) => c.score === best && i > 0);
  return (
    <ol className="flex flex-col gap-1.5 text-xs">
      {candidates.map((c, i) => (
        <li key={i} className="grid grid-cols-[9rem_minmax(0,1fr)_3.5rem] items-center gap-3">
          <span className={`truncate ${i === bestIndex ? "font-medium text-fg" : "text-muted"}`} title={c.label}>
            {i === 0 ? "Unchanged model" : c.label}
          </span>
          <span className="relative h-2.5 rounded-sm bg-surface-2">
            <span
              className={`absolute inset-y-0 left-0 rounded-sm ${i === bestIndex ? "bg-accent" : i === 0 ? "bg-faint" : "bg-accent/35"}`}
              style={{ width: `${c.score / 100}%` }}
            />
            {target !== null && <span className="absolute -inset-y-1 w-px bg-fg/60" style={{ left: `${target / 100}%` }} title={`Target ${(target / 100).toFixed(1)}%`} />}
          </span>
          <span className={`num text-right ${i === bestIndex ? "font-medium" : "text-muted"}`}>{(c.score / 100).toFixed(1)}%</span>
        </li>
      ))}
      {target !== null && <li className="mt-1 text-faint">The line marks the target, {(target / 100).toFixed(1)}%. Scores are on part of the training pool.</li>}
    </ol>
  );
}

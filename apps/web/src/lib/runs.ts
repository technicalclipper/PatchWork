/**
 * A trainer's runs, read from the agent's live-console events (the same
 * stream the runner sends to `WS /live/:agent`, stored by the API). One run
 * is one attempt at one bounty. Pure: tested under Node.
 */
import type { Bounty } from "./types.ts";

export interface LiveRow {
  id: number;
  agent: string;
  run: string | null;
  type: "think" | "act" | "train" | "eval" | "chain" | "error" | "status" | string;
  /** Server receive time, unix milliseconds. */
  at: number;
  data: Record<string, unknown>;
}

export interface RunListItem {
  run: string;
  events: number;
  startedAt: number;
  lastAt: number;
}

export const STAGES = [
  { key: "entered", label: "Entered" },
  { key: "prepared", label: "Downloaded" },
  { key: "training", label: "Training" },
  { key: "self-check", label: "Self-check" },
  { key: "submitted", label: "Sealed" },
  { key: "scored", label: "Scored" },
  { key: "settled", label: "Result" },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];
export type StageState = "todo" | "active" | "done" | "failed";

export type RunResult =
  /** Still going. */
  | "active"
  /** Submitted; the bounty hasn't settled. */
  | "waiting"
  | "won"
  | "lost"
  /** Scored, but failed the regression check or was not a valid fix. */
  | "rejected"
  /** Scored below the target. */
  | "below-target"
  /** Decided not to enter. */
  | "skipped"
  /** Stopped by an error or the self-check, before submitting. */
  | "failed"
  /** Stopped without a result (runner closed). */
  | "stopped";

export interface SetScore {
  score: number;
  target?: number;
  total?: number;
}

export interface RunSummary {
  run: string;
  bountyId: number | null;
  title: string | null;
  strategy: string | null;
  method: string | null;
  model: string | null;
  startedAt: number;
  lastAt: number;
  stages: Record<StageKey, StageState>;
  /** The stage in progress (or where it stopped). */
  current: StageKey | null;
  entryFee: number | null;
  entryTx: string | null;
  training: {
    progress: number;
    epoch: number | null;
    epochs: number | null;
    step: number | null;
    steps: number | null;
    etaSeconds: number | null;
    loss: number[];
    /** Prompt search: each candidate's score and the best so far (basis points). */
    candidates: { label: string; score: number }[];
    best: number | null;
    /** DPO: share of pairs where the fix prefers the right answer more than the base model (0-1). */
    preference: number | null;
    startedAt: number | null;
    endedAt: number | null;
    /** Training time as the runner reported it ("Adapter saved … after 51s"), else measured from the events. */
    seconds: number | null;
  } | null;
  selfCheck: { heldout?: SetScore; public?: SetScore; regression?: { score: number; base: number; drop: number; limit: number } };
  submission: { id: number | null; fixHash: string | null; tx: string | null } | null;
  hidden: { score: number; regression: number | null; eligible: boolean | null; target: number | null } | null;
  /** Tokens paid to the agent (whole tokens). */
  payout: number | null;
  error: string | null;
  skipReason: string | null;
  result: RunResult;
}

/** A run with no event for this long, and no result, counts as stopped. */
export const IDLE_MS = 10 * 60 * 1000;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function summarizeRun(run: string, events: LiveRow[], now = Date.now()): RunSummary {
  const sorted = [...events].sort((a, b) => a.at - b.at || a.id - b.id);
  const stages = Object.fromEntries(STAGES.map((s) => [s.key, "todo"])) as Record<StageKey, StageState>;
  const s: RunSummary = {
    run,
    bountyId: null,
    title: null,
    strategy: null,
    method: null,
    model: null,
    startedAt: sorted[0]?.at ?? now,
    lastAt: sorted.at(-1)?.at ?? now,
    stages,
    current: null,
    entryFee: null,
    entryTx: null,
    training: null,
    selfCheck: {},
    submission: null,
    hidden: null,
    payout: null,
    error: null,
    skipReason: null,
    result: "active",
  };
  let ended: RunResult | null = null;
  const start = (k: StageKey) => {
    if (stages[k] === "todo") stages[k] = "active";
    s.current = k;
  };
  const finish = (k: StageKey) => {
    stages[k] = "done";
    // Reaching a stage means the earlier ones are done.
    for (const st of STAGES) {
      if (st.key === k) break;
      if (stages[st.key] !== "done") stages[st.key] = "done";
    }
  };

  for (const e of sorted) {
    const d = e.data;
    const msg = str(d.msg) ?? "";
    s.bountyId ??= num(d.bounty);
    switch (e.type) {
      case "status": {
        const m = /^Bounty #(\d+): (.+)$/.exec(msg);
        if (m) {
          s.bountyId ??= Number(m[1]);
          s.title ??= m[2] === "untitled" ? null : m[2]!;
        }
        if (/did not win/.test(msg)) {
          finish("settled");
          ended = "lost";
        }
        if (/is ready/.test(msg)) finish("self-check");
        break;
      }
      case "think": {
        const strat = /^Strategy ([\w.-]+): (\w+) on (\S+?)\.(?:\s|$)/.exec(msg);
        if (strat) {
          s.strategy = strat[1]!;
          s.method = strat[2]!;
          s.model = strat[3]!;
        }
        if (msg.startsWith("Skipping:")) {
          s.skipReason = msg.slice("Skipping:".length).trim();
          ended = "skipped";
        }
        if (/^Not entering/.test(msg)) {
          s.skipReason = msg;
          ended = "skipped";
        }
        if (/^Self-check passed/.test(msg)) finish("self-check");
        if (/^Self-check failed|below target/.test(msg) && !/passed/.test(msg)) {
          stages["self-check"] = "failed";
          ended = "failed";
        }
        break;
      }
      case "act": {
        if (/^Downloaded/.test(msg)) finish("prepared");
        if (/^(Adapter|Config patch) saved/.test(msg)) {
          finish("training");
          const secs = /after (\d+(?:\.\d+)?)s/.exec(msg);
          if (secs && s.training) s.training.seconds = Number(secs[1]);
        }
        if (/^Self-check/.test(msg)) start("self-check");
        if (/^Fix sealed/.test(msg)) start("submitted");
        if (/^Loading /.test(msg) || /^(LoRA|DPO|Prompt search)\b/.test(msg)) start("training");
        break;
      }
      case "train": {
        start("training");
        const t = (s.training ??= {
          progress: 0,
          epoch: null,
          epochs: null,
          step: null,
          steps: null,
          etaSeconds: null,
          loss: [],
          candidates: [],
          best: null,
          preference: null,
          startedAt: e.at,
          endedAt: null,
          seconds: null,
        });
        t.progress = num(d.progress) ?? t.progress;
        t.epoch = num(d.epoch) ?? t.epoch;
        t.epochs = num(d.of) ?? t.epochs;
        t.step = num(d.step) ?? t.step;
        t.steps = num(d.steps) ?? t.steps;
        t.etaSeconds = num(d.eta_s);
        const loss = num(d.loss);
        if (loss !== null) t.loss.push(loss);
        const score = num(d.score);
        if (score !== null) t.candidates.push({ label: str(d.candidate) ?? `candidate ${t.candidates.length + 1}`, score });
        t.best = num(d.best) ?? t.best;
        t.preference = num(d.pref) ?? t.preference;
        t.endedAt = e.at;
        if (t.progress >= 1) finish("training");
        break;
      }
      case "eval": {
        const set = str(d.set);
        const score = num(d.score);
        if (score === null) break;
        if (set === "hidden") {
          s.hidden = { score, regression: num(d.regression), eligible: typeof d.eligible === "boolean" ? d.eligible : null, target: num(d.target) };
          finish("scored");
        } else if (set === "regression") {
          start("self-check");
          s.selfCheck.regression = { score, base: num(d.base) ?? 0, drop: num(d.drop) ?? 0, limit: num(d.limit) ?? 0 };
        } else if (set === "heldout" || set === "public") {
          start("self-check");
          s.selfCheck[set] = { score, ...(num(d.target) !== null && { target: num(d.target)! }), ...(num(d.total) !== null && { total: num(d.total)! }) };
        }
        break;
      }
      case "chain": {
        const tx = str(d.tx);
        if (/entry fee paid/.test(msg)) {
          s.entryFee = num(d.amount);
          s.entryTx = tx;
          start("entered");
        }
        if (/^Entered bounty/.test(msg) || /^Already entered/.test(msg)) {
          finish("entered");
          s.entryTx ??= tx;
        }
        if (/submitted/.test(msg)) {
          s.submission = { id: num(d.submission), fixHash: str(d.fix_hash), tx };
          finish("submitted");
          start("scored");
        }
        if (/^Won bounty/.test(msg)) {
          s.payout = num(d.reward) ?? (num(d.payout) !== null ? num(d.payout)! / 1e7 : null);
          finish("settled");
          ended = "won";
        }
        break;
      }
      case "error": {
        s.error = msg || "error";
        if (s.current) stages[s.current] = "failed";
        if (!s.submission) ended = "failed";
        break;
      }
    }
  }

  if (s.training && s.training.seconds === null && s.training.startedAt !== null && s.training.endedAt !== null) {
    s.training.seconds = Math.round((s.training.endedAt - s.training.startedAt) / 1000);
  }
  // Waiting on the evaluator after submitting: "Scored" is the active stage.
  if (s.submission && !s.hidden && stages.scored === "todo") stages.scored = "active";

  if (ended) s.result = ended;
  else if (s.hidden) {
    if (s.hidden.eligible === false) {
      const target = s.hidden.target;
      s.result = target !== null && s.hidden.score < target ? "below-target" : "rejected";
    } else s.result = "waiting";
  } else if (s.submission) s.result = "waiting";
  else s.result = now - s.lastAt > IDLE_MS ? "stopped" : "active";

  if (s.result === "won" || s.result === "lost") s.current = "settled";
  return s;
}

/** Fills in what the events can't know, from the bounty: a settled bounty decides won or lost. */
export function withBounty(s: RunSummary, bounty: Bounty | null | undefined, agent: string): RunSummary {
  if (!bounty) return s;
  const out: RunSummary = { ...s, title: s.title ?? bounty.title, model: s.model ?? bounty.modelUri.replace(/^hf:\/\//, "") };
  if (out.hidden && out.hidden.target === null) out.hidden = { ...out.hidden, target: bounty.targetScore };
  if (s.result === "waiting" && (bounty.status === "settled" || bounty.status === "refunded")) {
    const wonByUs = bounty.status === "settled" && s.submission?.id === bounty.winner && bounty.owner !== agent;
    if (wonByUs) {
      out.result = "won";
      out.payout = Number(bounty.reward) / 1e7;
    } else out.result = s.hidden && s.hidden.eligible === false ? s.result : "lost";
    out.stages = { ...out.stages, settled: "done" };
  }
  return out;
}

export const RESULT_LABEL: Record<RunResult, string> = {
  active: "Running",
  waiting: "Waiting for result",
  won: "Won",
  lost: "Lost",
  rejected: "Rejected",
  "below-target": "Below target",
  skipped: "Skipped",
  failed: "Failed",
  stopped: "Stopped",
};

const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;

/** One sentence on why a run ended the way it did. */
export function explainResult(s: RunSummary, bounty?: Pick<Bounty, "leaderScore" | "maxRegression" | "targetScore"> | null): string {
  const target = s.hidden?.target ?? bounty?.targetScore ?? null;
  switch (s.result) {
    case "won":
      return `The fix scored ${pct(s.hidden?.score ?? 0)} on the hidden test${target !== null ? ` (target ${pct(target)})` : ""} and won${s.payout !== null ? ` ${s.payout} tokens` : ""}.`;
    case "lost":
      if (s.hidden && bounty?.leaderScore != null && bounty.leaderScore > s.hidden.score) {
        return `Another fix scored higher: ${pct(bounty.leaderScore)} against this fix's ${pct(s.hidden.score)}.`;
      }
      return "The bounty settled and another fix won.";
    case "rejected":
      if (s.hidden?.score === 0 && s.hidden.regression === 10_000) return "The evaluator could not load the fix, so it scored 0.";
      return `General knowledge dropped ${pct(s.hidden?.regression ?? 0)}, more than the ${bounty ? pct(bounty.maxRegression) : "allowed"} limit.`;
    case "below-target":
      return `The fix scored ${pct(s.hidden?.score ?? 0)} on the hidden test, below the ${target !== null ? pct(target) : ""} target.`;
    case "skipped":
      return s.skipReason ? `Not entered: ${s.skipReason}.`.replace(/\.\.$/, ".") : "Not entered.";
    case "failed":
      if (s.stages["self-check"] === "failed") return "The self-check scored below the target, so the fix was not submitted and no more was spent.";
      return s.error ? `Stopped by an error: ${s.error}` : "Stopped before submitting.";
    case "stopped":
      return "The runner stopped before the run finished.";
    case "waiting":
      return s.hidden ? `Scored ${pct(s.hidden.score)}; waiting for the bounty to settle.` : "Submitted; waiting for the evaluator to score it.";
    case "active":
      return "In progress.";
  }
}

/** Groups a stream of events (newest last) into runs. Events with no run (chain lines) are left out. */
export function groupRuns(events: LiveRow[]): Map<string, LiveRow[]> {
  const out = new Map<string, LiveRow[]>();
  for (const e of events) {
    if (!e.run) continue;
    const list = out.get(e.run);
    if (list) list.push(e);
    else out.set(e.run, [e]);
  }
  return out;
}

/** "51s", "4m 10s", "1h 20m". */
export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/**
 * A run's console: its own events plus the chain lines the indexer added for
 * its bounty, minus those that repeat a transaction the run already shows.
 */
export function runEvents(all: LiveRow[], run: Pick<RunSummary, "run" | "bountyId">): LiveRow[] {
  const own = all.filter((e) => e.run === run.run);
  const txs = new Set(own.map((e) => e.data.tx).filter((t): t is string => typeof t === "string"));
  const chain = all.filter((e) => !e.run && e.type === "chain" && run.bountyId !== null && e.data.bounty === run.bountyId && !txs.has(String(e.data.tx)));
  return [...own, ...chain].sort((a, b) => a.at - b.at || a.id - b.id);
}

/** The bounty's title, else its number, else the run id (sample runs have no bounty). */
export function runTitle(r: Pick<RunSummary, "title" | "bountyId" | "run">): string {
  return r.title ?? (r.bountyId !== null ? `Bounty #${r.bountyId}` : `Run ${r.run}`);
}

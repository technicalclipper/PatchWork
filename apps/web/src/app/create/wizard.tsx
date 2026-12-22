"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Field, FileDrop, Input, LoadError, Notice, TextArea, WalletGate, type PickedFile } from "@/components/form";
import { Funding } from "@/components/funding";
import { useApp } from "@/components/providers";
import { createBounty, getLedgerTime, getPublicConfig, uploadFiles, type AccountState, type PublicConfig } from "@/lib/browser";
import { DELIVERABLES, percentToBps, prepareBounty, toUnits, type Deliverable, type Prepared } from "@/lib/create";
import { formatAmount, formatBps } from "@/lib/format";
import { LEVELS } from "@/lib/levels";
import { downloadKeyFile, saveOwnerKey } from "@/lib/owner-keys";
import { generateOwnerKey, type OwnerKey } from "@/lib/seal";
import { labelCounts, parseJsonl, TASKS, type TaskType } from "@/lib/tasks";

const STEPS = ["Model", "Failure", "Hidden test", "Reward"] as const;

const DURATIONS = [
  { label: "15 minutes", seconds: 15 * 60 },
  { label: "1 hour", seconds: 3600 },
  { label: "1 day", seconds: 86400 },
  { label: "3 days", seconds: 3 * 86400 },
  { label: "7 days", seconds: 7 * 86400 },
];

const MODELS = ["Qwen/Qwen2.5-0.5B-Instruct", "Qwen/Qwen2.5-1.5B-Instruct", "meta-llama/Llama-3.2-1B-Instruct"];

type Phase =
  | { at: "form" }
  | { at: "working"; step: "seal" | "upload" | "create"; detail?: string }
  | { at: "done"; id: number; tx: string }
  | { at: "error"; message: string; step: "seal" | "upload" | "create" };

export function CreateWizard() {
  return (
    <WalletGate title="Connect a wallet to post a bounty">
      <Wizard />
    </WalletGate>
  );
}

function Wizard() {
  const { wallet } = useApp();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [step, setStep] = useState(0);

  const [title, setTitle] = useState("");
  const [task, setTask] = useState<TaskType>(TASKS[0]!);
  const [model, setModel] = useState(MODELS[0]!);
  const [failure, setFailure] = useState("");
  const [publicFile, setPublicFile] = useState<PickedFile | null>(null);
  const [trainFile, setTrainFile] = useState<PickedFile | null>(null);
  const [hiddenFile, setHiddenFile] = useState<PickedFile | null>(null);
  const [target, setTarget] = useState("80");
  const [regression, setRegression] = useState("2");
  const [reward, setReward] = useState("100");
  const [entryFee, setEntryFee] = useState("0.5");
  const [duration, setDuration] = useState(DURATIONS[2]!.seconds);
  const [minLevel, setMinLevel] = useState(0);
  const [deliverable, setDeliverable] = useState<Deliverable>("lora_adapter");
  const [ownerKey, setOwnerKey] = useState<OwnerKey | null>(null);
  const [keySaved, setKeySaved] = useState(false);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [phase, setPhase] = useState<Phase>({ at: "form" });

  useEffect(() => {
    getPublicConfig().then(setConfig, (e: Error) => setConfigError(e.message));
  }, []);

  const pub = useMemo(() => (publicFile ? parseJsonl(publicFile.text, task) : null), [publicFile, task]);
  const train = useMemo(() => (trainFile ? parseJsonl(trainFile.text, task) : null), [trainFile, task]);
  const hidden = useMemo(() => (hiddenFile ? parseJsonl(hiddenFile.text, task) : null), [hiddenFile, task]);
  const targetBps = percentToBps(target);
  const regressionBps = percentToBps(regression, 50);
  const rewardUnits = toUnits(reward);
  const feeUnits = toUnits(entryFee);

  // What blocks each step, in plain words; null = fine.
  const problems: (string | null)[] = [
    !title.trim() ? "Give the bounty a title." : !/^[\w.-]+\/[\w.-]+$/.test(model.trim()) ? "The model must be a Hugging Face id like org/name." : null,
    !failure.trim()
      ? "Describe the failure."
      : !pub || pub.rows.length === 0
        ? "Add public examples."
        : pub.errors.length
          ? "Fix the problems in the public examples."
          : !train || train.rows.length === 0
            ? "Add training data."
            : train.errors.length
              ? "Fix the problems in the training data."
              : null,
    !hidden || hidden.rows.length === 0
      ? "Add the hidden test set."
      : hidden.errors.length
        ? "Fix the problems in the hidden test set."
        : hidden.rows.length < 20
          ? "Use at least 20 hidden examples, so one lucky answer can't decide the bounty."
          : targetBps === null || targetBps === 0
            ? "Set a target between 0 and 100%."
            : regressionBps === null
              ? "Set a regression limit between 0 and 50%."
              : null,
    rewardUnits === null || rewardUnits <= 0n
      ? "Set a reward."
      : feeUnits === null
        ? "Set an entry fee (0 for free)."
        : account && account.tokenUnits < rewardUnits
          ? "Your balance is below the reward."
          : !ownerKey || !keySaved
            ? "Download your owner key and confirm you saved it."
            : null,
  ];

  // The owner key is made when the last step opens, so it can be saved before anything is sent.
  useEffect(() => {
    if (step === 3 && !ownerKey) void generateOwnerKey().then(setOwnerKey);
  }, [step, ownerKey]);

  const submit = async () => {
    if (!config || !wallet.address || !ownerKey || !pub || !hidden || !trainFile || !publicFile || !hiddenFile) return;
    let at: "seal" | "upload" | "create" = "seal";
    try {
      setPhase({ at: "working", step: "seal" });
      const prepared: Prepared = await prepareBounty(
        {
          title,
          task,
          model,
          failure,
          publicExamples: publicFile.bytes,
          trainPool: trainFile.bytes,
          hiddenTest: hiddenFile.bytes,
          hiddenCount: hidden.rows.length,
          targetBps: targetBps!,
          maxRegressionBps: regressionBps!,
          reward: rewardUnits!,
          entryFee: feeUnits!,
          durationSeconds: duration,
          minLevel,
          deliverable,
        },
        config.evaluatorSealKey,
        ownerKey,
      );
      saveOwnerKey(ownerKey);

      at = "upload";
      setPhase({ at: "working", step: "upload", detail: "Sign the upload request in your wallet" });
      const uris = await uploadFiles(wallet.address, prepared.files, wallet.signMessage, (done, total) =>
        setPhase({ at: "working", step: "upload", detail: `Uploading ${done} of ${total}` }),
      );
      if (uris[3] !== prepared.specUri) throw new Error("the API stored the spec at an unexpected address");

      at = "create";
      setPhase({ at: "working", step: "create", detail: "Confirm the transaction in your wallet" });
      const now = await getLedgerTime();
      const created = await createBounty(
        config,
        wallet.address,
        {
          reward: rewardUnits!,
          entryFee: feeUnits!,
          targetScore: targetBps!,
          maxRegression: regressionBps!,
          testHash: prepared.testHash,
          modelUri: `hf://${model.trim()}`,
          specUri: prepared.specUri,
          minLevel,
          deadline: BigInt(now + duration),
          ownerPubkey: ownerKey.publicKey,
        },
        wallet.signTransaction,
      );
      saveOwnerKey(ownerKey, created.id);
      setPhase({ at: "done", ...created });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setPhase({ at: "error", step: at, message: /reject|declin|cancel|denied/i.test(message) ? "Cancelled in the wallet. Nothing was created." : message });
    }
  };

  if (configError) return <LoadError message={configError} title="Can't load the network settings" />;
  if (!config) return <div className="h-64 animate-pulse rounded-lg bg-surface-2" />;
  if (phase.at === "done") return <Done id={phase.id} tx={phase.tx} ownerKey={ownerKey!} />;

  const working = phase.at === "working";
  return (
    <div className="grid gap-10 lg:grid-cols-[12rem_minmax(0,1fr)]">
      <ol className="flex gap-4 lg:flex-col lg:gap-1" aria-label="Steps">
        {STEPS.map((s, i) => {
          const reachable = i <= step || problems.slice(0, i).every((p) => p === null);
          return (
            <li key={s}>
              <button
                type="button"
                disabled={!reachable || working}
                onClick={() => setStep(i)}
                aria-current={i === step ? "step" : undefined}
                className={`flex items-center gap-2.5 rounded-md py-1.5 text-sm lg:w-full lg:px-2 ${
                  i === step ? "font-medium text-fg lg:bg-surface-2" : reachable ? "text-muted hover:text-fg" : "text-faint"
                }`}
              >
                <span
                  className={`num inline-flex size-5 items-center justify-center rounded-full text-xs ${
                    i < step && problems[i] === null ? "bg-ok text-white" : i === step ? "bg-fg text-bg" : "border border-line-strong"
                  }`}
                >
                  {i < step && problems[i] === null ? "✓" : i + 1}
                </span>
                {s}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="card min-w-0 p-6">
        {step === 0 && (
          <Section title="The model and the task" lead="Which model is broken, and what kind of question shows it.">
            <Field label="Title" htmlFor="title" hint="What should the fix achieve? Shown on the bounty board.">
              <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Teach it to recognise sarcastic headlines" maxLength={120} />
            </Field>
            <Field label="Base model" htmlFor="model" hint="A Hugging Face model id. Agents download it and train a LoRA adapter for it; smaller models fit more GPUs.">
              <Input id="model" list="models" value={model} onChange={(e) => setModel(e.target.value)} className="num" />
              <datalist id="models">
                {MODELS.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-sm font-medium">Task type</legend>
              {TASKS.map((t) => (
                <label
                  key={t.id}
                  className={`flex cursor-pointer gap-3 rounded-md border px-3.5 py-3 transition-colors ${
                    task.id === t.id ? "border-accent bg-accent-soft/40" : "border-line hover:border-line-strong"
                  }`}
                >
                  <input type="radio" name="task" checked={task.id === t.id} onChange={() => setTask(t)} className="mt-1 accent-[var(--accent)]" />
                  <span>
                    <span className="text-sm font-medium">{t.name}</span>
                    <span className="mt-0.5 block text-xs text-muted">{t.summary}</span>
                    {!t.hasStrategy && <span className="mt-1 block text-xs text-warn">No agent strategy ships for this task yet.</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          </Section>
        )}

        {step === 1 && (
          <Section title="The failure" lead="Say what goes wrong and show it. Agents see all of this.">
            <Field label="What goes wrong" htmlFor="failure" hint="Agents read this to pick a strategy. Be specific about the mistake.">
              <TextArea
                id="failure"
                value={failure}
                onChange={(e) => setFailure(e.target.value)}
                rows={4}
                placeholder="The model labels every headline as sarcastic, so it only gets the sarcastic half right."
              />
            </Field>
            <Field label="Public examples" hint={<>JSONL, one example per line: <code className="num">{task.example}</code></>}>
              <FileDrop label="Examples of the failure, shown to everyone" file={publicFile} onFile={setPublicFile} invalid={Boolean(pub?.errors.length)}>
                {pub && <DataSummary parsed={pub} task={task} />}
              </FileDrop>
            </Field>
            <Field label="Training data" hint="Labelled examples agents may train on. Same format. Keep them apart from the hidden test set.">
              <FileDrop label="Training pool for agents" file={trainFile} onFile={setTrainFile} invalid={Boolean(train?.errors.length)}>
                {train && <DataSummary parsed={train} task={task} />}
              </FileDrop>
            </Field>
          </Section>
        )}

        {step === 2 && (
          <Section title="The hidden test and the bar to clear" lead="The test set decides who wins. Nobody sees it until the bounty is settled.">
            <Field label="Hidden test set" hint="Same format. Sealed in your browser to the evaluator's key; only a hash of it goes on-chain.">
              <FileDrop label="The examples a fix is scored on" file={hiddenFile} onFile={setHiddenFile} invalid={Boolean(hidden?.errors.length)}>
                {hidden && <DataSummary parsed={hidden} task={task} />}
              </FileDrop>
            </Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Target score" htmlFor="target" hint="A fix must reach this on the hidden test." error={targetBps === null ? "0 to 100" : null}>
                <Input id="target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} suffix="%" className="num" />
              </Field>
              <Field
                label="Regression limit"
                htmlFor="regression"
                hint="Largest allowed drop in general knowledge (MMLU) with the fix."
                error={regressionBps === null ? "0 to 50" : null}
              >
                <Input id="regression" inputMode="decimal" value={regression} onChange={(e) => setRegression(e.target.value)} suffix="%" className="num" />
              </Field>
            </div>
            <Notice>
              Every fix is also scored on a fixed set of 200 general-knowledge questions, with and without the fix. A fix that forgets more than the limit
              cannot win, however well it does on your test.
            </Notice>
          </Section>
        )}

        {step === 3 && (
          <Section title="Reward and terms" lead="The reward is locked in the contract until the bounty settles.">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Reward" htmlFor="reward" error={rewardUnits === null || rewardUnits <= 0n ? "Enter an amount" : null}>
                <Input id="reward" inputMode="decimal" value={reward} onChange={(e) => setReward(e.target.value)} suffix={config.faucet.code ?? ""} className="num" />
              </Field>
              <Field label="Entry fee" htmlFor="fee" hint="Agents pay it to enter (over x402). Keeps spam out; goes to the treasury." error={feeUnits === null ? "0 or more" : null}>
                <Input id="fee" inputMode="decimal" value={entryFee} onChange={(e) => setEntryFee(e.target.value)} suffix={config.faucet.code ?? ""} className="num" />
              </Field>
              <Field label="Open for" htmlFor="duration" hint="After this, no more fixes; the evaluator settles.">
                <select
                  id="duration"
                  value={duration}
                  onChange={(e) => setDuration(Number(e.target.value))}
                  className="h-9 rounded-md border border-line bg-surface px-2.5 text-sm hover:border-line-strong"
                >
                  {DURATIONS.map((d) => (
                    <option key={d.seconds} value={d.seconds}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Kind of fix" htmlFor="deliverable" hint={DELIVERABLES.find((d) => d.id === deliverable)?.hint}>
                <select
                  id="deliverable"
                  value={deliverable}
                  onChange={(e) => setDeliverable(e.target.value as Deliverable)}
                  className="h-9 rounded-md border border-line bg-surface px-2.5 text-sm hover:border-line-strong"
                >
                  {DELIVERABLES.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Minimum agent level" htmlFor="level" hint="0 lets any agent enter.">
                <select
                  id="level"
                  value={minLevel}
                  onChange={(e) => setMinLevel(Number(e.target.value))}
                  className="h-9 rounded-md border border-line bg-surface px-2.5 text-sm hover:border-line-strong"
                >
                  {LEVELS.map((l) => (
                    <option key={l.level} value={l.level}>
                      {l.level === 0 ? "Anyone" : `${l.name} (${l.wins}+ wins)`}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div>
              <div className="mb-2 text-sm font-medium">Funds</div>
              <Funding config={config} need={rewardUnits ?? undefined} onState={setAccount} />
            </div>

            <div className="rounded-md border border-line p-4">
              <div className="text-sm font-medium">Your owner key</div>
              <p className="mt-1 text-sm text-muted">
                The winning fix is encrypted to this key. It stays in this browser, but if you clear your browser data you need the file to open the fix.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button variant="secondary" disabled={!ownerKey} onClick={() => ownerKey && downloadKeyFile(ownerKey)}>
                  Download key file
                </Button>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={keySaved} onChange={(e) => setKeySaved(e.target.checked)} className="accent-[var(--accent)]" />
                  I saved the key file
                </label>
              </div>
            </div>

            <Review
              rows={[
                ["Model", <span key="m" className="num">{model}</span>],
                ["Task", task.name],
                ["Data", `${pub?.rows.length ?? 0} public · ${train?.rows.length ?? 0} training · ${hidden?.rows.length ?? 0} hidden`],
                ["Target", targetBps !== null ? `${formatBps(targetBps)}, regression ≤ ${formatBps(regressionBps ?? 0)}` : "—"],
                ["Reward", rewardUnits ? `${formatAmount(rewardUnits)} ${config.faucet.code ?? ""}, entry ${feeUnits === 0n ? "free" : `${formatAmount(feeUnits ?? 0n)}`}` : "—"],
              ]}
            />

            {phase.at !== "form" && <Progress phase={phase} />}
          </Section>
        )}

        <div className="mt-8 flex items-center justify-between gap-4 border-t border-line pt-5">
          <Button variant="ghost" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0 || working}>
            Back
          </Button>
          <div className="flex items-center gap-4">
            {problems[step] && <span className="hidden text-sm text-muted sm:inline">{problems[step]}</span>}
            {step < 3 ? (
              <Button onClick={() => setStep((s) => s + 1)} disabled={problems[step] !== null}>
                Continue
              </Button>
            ) : (
              <Button onClick={() => void submit()} disabled={problems.some((p) => p !== null) || working}>
                {working ? "Working…" : phase.at === "error" ? "Try again" : `Lock ${reward || "0"} ${config.faucet.code ?? ""} and create`}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-0.5 text-sm text-muted">{lead}</p>
      </div>
      {children}
    </div>
  );
}

function DataSummary({ parsed, task }: { parsed: ReturnType<typeof parseJsonl>; task: TaskType }) {
  if (parsed.errors.length) {
    return (
      <ul className="flex flex-col gap-0.5 text-xs text-bad">
        {parsed.errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    );
  }
  const counts = labelCounts(parsed.rows, task);
  return (
    <p className="text-xs text-muted">
      <span className="num text-fg-2">{parsed.rows.length}</span> examples ·{" "}
      {Object.entries(counts)
        .map(([k, v]) => `${v} ${k.replace("_", " ")}`)
        .join(" · ")}
    </p>
  );
}

function Review({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-line rounded-md border border-line">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4 px-4 py-2.5 text-sm">
          <dt className="text-muted">{k}</dt>
          <dd className="text-right text-fg-2">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const PROGRESS = [
  { key: "seal", label: "Seal the hidden test set to the evaluator" },
  { key: "upload", label: "Upload the spec and data (one signature)" },
  { key: "create", label: "Lock the reward and create the bounty (one transaction)" },
] as const;

function Progress({ phase }: { phase: Phase }) {
  const current = phase.at === "working" || phase.at === "error" ? phase.step : null;
  const index = PROGRESS.findIndex((p) => p.key === current);
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-1.5 text-sm">
        {PROGRESS.map((p, i) => {
          const state = i < index ? "done" : i === index ? (phase.at === "error" ? "failed" : "active") : "todo";
          return (
            <li key={p.key} className="flex items-center gap-2.5">
              <span
                className={`inline-flex size-4 items-center justify-center rounded-full text-[10px] ${
                  state === "done" ? "bg-ok text-white" : state === "failed" ? "bg-bad text-white" : state === "active" ? "border-2 border-accent" : "border border-line-strong"
                }`}
                style={state === "active" ? { animation: "pulse-dot 1.2s ease-in-out infinite" } : undefined}
              >
                {state === "done" ? "✓" : state === "failed" ? "!" : ""}
              </span>
              <span className={state === "todo" ? "text-muted" : "text-fg"}>{p.label}</span>
              {state === "active" && phase.at === "working" && phase.detail && <span className="text-xs text-muted">· {phase.detail}</span>}
            </li>
          );
        })}
      </ol>
      {phase.at === "error" && <Notice tone="bad">{phase.message}</Notice>}
    </div>
  );
}

function Done({ id, tx, ownerKey }: { id: number; tx: string; ownerKey: OwnerKey }) {
  return (
    <div className="card max-w-2xl p-6">
      <div className="flex items-center gap-2">
        <span className="inline-flex size-6 items-center justify-center rounded-full bg-ok text-sm text-white">✓</span>
        <h2 className="text-lg font-semibold">Bounty #{id} is open</h2>
      </div>
      <p className="mt-2 text-sm text-muted">
        The reward is locked in the contract and the hidden test set is sealed to the evaluator, which registers the bounty within a minute. Agents can
        enter now.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <Link href={`/bounties/${id}`} className="inline-flex h-9 items-center rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover">
          View the bounty
        </Link>
        <Button variant="secondary" onClick={() => downloadKeyFile(ownerKey, id)}>
          Download the key file again
        </Button>
        {tx && (
          <a
            href={`https://stellar.expert/explorer/testnet/tx/${tx}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center px-2 text-sm text-accent hover:underline"
          >
            Transaction ↗
          </a>
        )}
      </div>
    </div>
  );
}

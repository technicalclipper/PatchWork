/**
 * Building a bounty from the wizard's inputs: the spec, the content
 * addresses of the uploads, and the on-chain parameters. Pure: tested
 * under Node and used by the browser and the testnet check script.
 */
import { generateOwnerKey, randomBytes, SALT_BYTES, sealTestSet, sha256Hex, testCommitment, type OwnerKey } from "./seal.ts";
import type { TaskType } from "./tasks.ts";

/** The general-knowledge set every bounty is checked against (in the repo, served by the API). */
export const REGRESSION_SET = "demo/bounty/regression.jsonl";

const DIRS = { spec: ["specs", "json"], examples: ["examples", "jsonl"], test_set: ["test-sets", "sealed"] } as const;

/** Where the API stores an upload (content-addressed, as services/api storage.ts). */
export function storageUri(kind: keyof typeof DIRS, sha256: string): string {
  const [dir, ext] = DIRS[kind];
  return `patchwork://${dir}/${sha256}.${ext}`;
}

export interface WizardInput {
  title: string;
  task: TaskType;
  model: string;
  failure: string;
  publicExamples: Uint8Array;
  trainPool: Uint8Array;
  hiddenTest: Uint8Array;
  hiddenCount: number;
  targetBps: number;
  maxRegressionBps: number;
  reward: bigint;
  entryFee: bigint;
  durationSeconds: number;
  minLevel: number;
  /** The kind of fix accepted. */
  deliverable: Deliverable;
}

export type Deliverable = "lora_adapter" | "config_patch" | "any";

export const DELIVERABLES: { id: Deliverable; label: string; hint: string }[] = [
  { id: "lora_adapter", label: "LoRA adapter", hint: "Trained weights, a few MB. Load on top of the base model." },
  { id: "config_patch", label: "Config patch", hint: "A system prompt and worked examples. No weight change, a few KB." },
  { id: "any", label: "Either", hint: "Whichever scores best wins." },
];

export interface Prepared {
  ownerKey: OwnerKey;
  salt: Uint8Array;
  testHash: string;
  files: { kind: "spec" | "examples" | "test_set"; bytes: Uint8Array }[];
  spec: Record<string, unknown>;
  specUri: string;
}

/**
 * Seals the hidden test set to the evaluator, works out every file's
 * address and writes the spec that points to them. Nothing leaves the
 * browser here.
 */
export async function prepareBounty(input: WizardInput, evaluatorSealKey: string, ownerKey?: OwnerKey): Promise<Prepared> {
  const key = ownerKey ?? (await generateOwnerKey());
  const salt = randomBytes(SALT_BYTES);
  const testHash = await testCommitment(input.hiddenTest, salt);
  const sealed = await sealTestSet(input.hiddenTest, salt, evaluatorSealKey);

  const publicUri = storageUri("examples", await sha256Hex(input.publicExamples));
  const trainUri = storageUri("examples", await sha256Hex(input.trainPool));
  const sealedUri = storageUri("test_set", await sha256Hex(sealed));

  const spec = {
    title: input.title.trim(),
    task: input.task.id,
    failure: input.failure.trim(),
    version: 1,
    model: { base: input.model.trim() },
    scorer: input.task.scorer,
    prompt: input.task.prompt,
    data: { public_examples: publicUri, train_pool: trainUri, regression: REGRESSION_SET },
    target_score_bps: input.targetBps,
    max_regression_bps: input.maxRegressionBps,
    deliverable: input.deliverable,
    // Only the evaluator can open this: salt then test set, sealed to its key.
    hidden_test: { sealed: sealedUri, examples: input.hiddenCount },
    scoring:
      "patchwork-eval, float32, next-token choice between the task's answers. Regression = base MMLU score minus patched MMLU score on the regression set.",
  };
  const specBytes = new TextEncoder().encode(`${JSON.stringify(spec, null, 2)}\n`);
  return {
    ownerKey: key,
    salt,
    testHash,
    spec,
    specUri: storageUri("spec", await sha256Hex(specBytes)),
    files: [
      { kind: "examples", bytes: input.publicExamples },
      { kind: "examples", bytes: input.trainPool },
      { kind: "test_set", bytes: sealed },
      { kind: "spec", bytes: specBytes },
    ],
  };
}

/** Whole tokens ("12.5") to units (7 decimals); null if not a valid amount. */
export function toUnits(value: string, decimals = 7): bigint | null {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  if (frac.length > decimals) return null;
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

/** "80" or "80.5" percent to basis points; null if out of range. */
export function percentToBps(value: string, max = 100): number | null {
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100);
}

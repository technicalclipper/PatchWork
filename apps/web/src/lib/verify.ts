/**
 * Verifying a finished bounty in the browser, from the chain and published
 * files only (the same checks as `patchwork-evaluator audit`, minus the GPU):
 *
 * - the hidden test set is revealed, and sha256(test set ‖ salt) equals the
 *   commitment the owner made on-chain when creating the bounty
 * - it has the size the spec announced and every row is a valid example
 * - none of its examples appear in the public examples or training pool
 * - the winner is who the contract's rule picks from the posted scores
 *   (highest eligible score; the earlier submission on a tie)
 * - the winning fix's key was released to the owner
 *
 * Re-running the scores needs the model, so the page gives the command.
 */

import { contract } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import { parseJsonl, taskType } from "./tasks.ts";

/** Where repo-relative paths in the demo bounties' specs are published. */
export const REPO_RAW = "https://raw.githubusercontent.com/technicalclipper/PatchWork/main";

export type CheckState = "pass" | "fail" | "skip";

export interface Check {
  id: string;
  title: string;
  state: CheckState;
  detail: string;
}

export interface ChainBounty {
  id: number;
  status: string;
  testHash: string;
  specUri: string;
  targetScore: number;
  maxRegression: number;
  submissionCount: number;
  scoredCount: number;
  winner: number | null;
  ownerKeyReleased: boolean;
}

export interface ChainSubmission {
  id: number;
  agent: string;
  score: number | null;
  regression: number | null;
}

export interface ChainReveal {
  testUri: string;
  salt: string;
  revealedAt: number;
}

/** A public https address for a URI from the chain or a spec. */
export function publicUrl(uri: string, apiUrl: string): string | null {
  if (uri.startsWith("patchwork://")) return `${apiUrl.replace(/\/$/, "")}/files/${uri.slice("patchwork://".length)}`;
  const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+)$/.exec(uri);
  if (gh) return `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}`;
  if (uri.startsWith("https://")) return uri;
  if (!uri.includes("://") && !uri.startsWith("/") && !uri.split("/").includes("..")) return `${REPO_RAW}/${uri}`;
  return null;
}

/** The contract's rule: highest eligible score; on a tie, the earlier submission. */
export function expectedWinner(subs: ChainSubmission[], targetScore: number, maxRegression: number): number | null {
  let best: ChainSubmission | null = null;
  for (const s of subs) {
    if (s.score === null || s.regression === null) continue;
    if (s.regression > maxRegression || s.score < targetScore) continue;
    if (!best || s.score > best.score! || (s.score === best.score && s.id < best.id)) best = s;
  }
  return best?.id ?? null;
}

const exampleKey = (ex: Record<string, unknown>) =>
  String(ex.text ?? ex.question ?? JSON.stringify(ex))
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");

export interface VerifyInput {
  bounty: ChainBounty;
  submissions: ChainSubmission[];
  reveal: ChainReveal | null;
  /** sha256(test set ‖ salt), computed from the downloaded file. */
  commitment: string | null;
  testText: string | null;
  spec: { task?: string; hidden_test?: { examples?: number } } | null;
  /** Public files by name (public_examples, train_pool), as text. */
  publicFiles: Record<string, string>;
}

const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;

/** The checks, in order. Pure: everything is fetched beforehand. */
export function runChecks(v: VerifyInput): Check[] {
  const checks: Check[] = [];
  const add = (id: string, title: string, state: CheckState, detail: string) => checks.push({ id, title, state, detail });
  const b = v.bounty;
  const finished = b.status === "Settled" || b.status === "Refunded";
  add("finished", "The bounty is finished", finished ? "pass" : "fail", finished ? `${b.status}, ${b.scoredCount} of ${b.submissionCount} fixes scored` : `It is ${b.status}. Checks run after settlement or refund.`);
  if (!finished) return checks;

  if (!v.reveal) {
    add("revealed", "Test set revealed", "fail", "The owner or evaluator has not revealed the test set and salt yet.");
    return checks;
  }
  add("revealed", "Test set revealed", v.testText !== null ? "pass" : "fail", v.testText !== null ? `Downloaded from ${v.reveal.testUri}` : `Could not download ${v.reveal.testUri}`);
  if (v.testText === null || v.commitment === null) return checks;

  const match = v.commitment === b.testHash.toLowerCase();
  add(
    "commitment",
    "Matches the commitment made at creation",
    match ? "pass" : "fail",
    `sha256(test set ‖ salt) = ${v.commitment.slice(0, 16)}…, on-chain ${b.testHash.slice(0, 16)}…${match ? "" : ". The test set was changed after the bounty was created."}`,
  );
  if (!match) return checks;

  const task = v.spec?.task ? taskType(v.spec.task) : undefined;
  if (task) {
    const parsed = parseJsonl(v.testText, task);
    const announced = v.spec?.hidden_test?.examples;
    if (announced !== undefined) {
      add("size", "Announced size", parsed.rows.length + parsed.bad === announced ? "pass" : "fail", `${parsed.rows.length + parsed.bad} examples; the spec announced ${announced}`);
    }
    add("valid", "Every example is valid", parsed.bad === 0 ? "pass" : "fail", parsed.bad === 0 ? `${parsed.rows.length} valid ${task.id} examples` : parsed.errors.join("; "));
    const hidden = new Set(parsed.rows.map(exampleKey));
    const leaks = Object.entries(v.publicFiles).map(([name, text]) => {
      const rows = parseJsonl(text, task).rows;
      return { name: name.replace("_", " "), n: rows.filter((r) => hidden.has(exampleKey(r))).length, total: rows.length };
    });
    add(
      "no-leak",
      "Not in the public data",
      leaks.some((l) => l.n > 0) ? "fail" : leaks.length ? "pass" : "skip",
      leaks.length ? leaks.map((l) => `${l.n} of ${l.total} ${l.name} are in the test set`).join(", ") : "No public data to compare",
    );
  } else {
    add("valid", "Every example is valid", "skip", `Unknown task ${v.spec?.task ?? "(no spec)"}`);
  }

  const expected = expectedWinner(v.submissions, b.targetScore, b.maxRegression);
  if (b.status === "Settled") {
    const w = v.submissions.find((s) => s.id === b.winner);
    add(
      "winner",
      "The right fix won",
      expected === b.winner ? "pass" : "fail",
      `The contract's rule picks fix #${expected ?? "none"} from the posted scores; fix #${b.winner} was paid${w?.score != null ? ` (${pct(w.score)}, target ${pct(b.targetScore)})` : ""}`,
    );
    add("key", "Fix delivered to the owner", b.ownerKeyReleased ? "pass" : "fail", b.ownerKeyReleased ? "The winning fix's key was sealed to the owner at settlement" : "No key was released");
  } else {
    add("winner", "No eligible fix was skipped", expected === null ? "pass" : "fail", expected === null ? "Refunded, and no fix met the target within the regression limit" : `Refunded, but fix #${expected} was eligible`);
  }
  return checks;
}

// ---- reading the chain -----------------------------------------------------

export interface ChainView {
  bounty: ChainBounty;
  submissions: ChainSubmission[];
  reveal: ChainReveal | null;
}

const hex = (v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString("hex") : String(v ?? ""));
const opt = <T,>(v: T | null | undefined) => (v === undefined || v === null ? null : v);
const tag = (v: unknown) => (typeof v === "object" && v !== null && "tag" in v ? String((v as { tag: unknown }).tag) : String(v));

/** Reads a bounty, its submissions and reveal straight from the contract (simulated calls, no wallet). */
export async function readChain(cfg: { contractId: string; networkPassphrase: string; rpcUrl: string }, id: number): Promise<ChainView> {
  const client = (await contract.Client.from({ contractId: cfg.contractId, networkPassphrase: cfg.networkPassphrase, rpcUrl: cfg.rpcUrl })) as unknown as Record<
    string,
    (args: Record<string, unknown>) => Promise<{ result: unknown }>
  >;
  const read = async (fn: string, args: Record<string, unknown>) => {
    const r = (await client[fn]!(args)).result as { isOk?: () => boolean; unwrap?: () => unknown } | unknown;
    // Functions that return Result<T, Error> come back wrapped.
    return r && typeof r === "object" && "unwrap" in r && typeof (r as { unwrap: unknown }).unwrap === "function" ? (r as { unwrap: () => unknown }).unwrap() : r;
  };
  const raw = (await read("get_bounty", { id: BigInt(id) })) as Record<string, unknown>;
  const bounty: ChainBounty = {
    id,
    status: tag(raw.status),
    testHash: hex(raw.test_hash),
    specUri: String(raw.spec_uri),
    targetScore: Number(raw.target_score),
    maxRegression: Number(raw.max_regression),
    submissionCount: Number(raw.submission_count),
    scoredCount: Number(raw.scored_count),
    winner: opt(raw.winner) === null ? null : Number(raw.winner),
    ownerKeyReleased: opt(raw.owner_key) !== null,
  };
  const submissions: ChainSubmission[] = [];
  for (let i = 1; i <= bounty.submissionCount; i++) {
    const s = (await read("get_submission", { bounty_id: BigInt(id), submission_id: i })) as Record<string, unknown>;
    submissions.push({
      id: i,
      agent: String(s.agent),
      score: opt(s.score) === null ? null : Number(s.score),
      regression: opt(s.regression) === null ? null : Number(s.regression),
    });
  }
  const r = opt((await read("get_reveal", { bounty_id: BigInt(id) })) as Record<string, unknown> | null | undefined);
  const reveal = r ? { testUri: String(r.test_uri), salt: hex(r.salt), revealedAt: Number(r.revealed_at) } : null;
  return { bounty, submissions, reveal };
}

/** Downloads a published file as bytes. */
export async function fetchPublic(uri: string, apiUrl: string): Promise<Uint8Array> {
  const url = publicUrl(uri, apiUrl);
  if (!url) throw new Error(`no public address for ${uri}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

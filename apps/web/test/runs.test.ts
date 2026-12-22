import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { explainResult, formatDuration, groupRuns, summarizeRun, withBounty, type LiveRow } from "../src/lib/runs.ts";
import type { Bounty } from "../src/lib/types.ts";

const fixture = (name: string) => (JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures", name), "utf8")) as { items: LiveRow[] }).items;
const AGENT = "GCRBUAEJ7GZP72C5EXBU4ZQXVJO4HHMMV3KKNXKWWVPNUUQKHZC5CAVJ";

test("summarises the bounty #10 run from its events", () => {
  const events = fixture("run-r_d7a93982.json");
  const s = summarizeRun("r_d7a93982", events, events.at(-1)!.at + 1000);
  assert.equal(s.bountyId, 10);
  assert.equal(s.title, "Teach it to recognise sarcastic headlines");
  assert.equal(s.strategy, "label-lora-sft");
  assert.equal(s.method, "lora_sft");
  assert.equal(s.model, "Qwen/Qwen2.5-0.5B-Instruct");
  assert.equal(s.entryFee, 0.5);
  assert.equal(s.training?.seconds, 51);
  assert.equal(s.training?.steps, 226);
  assert.equal(s.training?.loss.length, 24);
  assert.deepEqual(s.selfCheck.heldout, { score: 8700, target: 8000, total: 200 });
  assert.equal(s.selfCheck.regression?.drop, 0);
  assert.equal(s.submission?.id, 1);
  assert.equal(s.hidden?.score, 9000);
  assert.equal(s.payout, 100);
  assert.equal(s.result, "won");
  assert.ok(Object.values(s.stages).every((st) => st === "done"), JSON.stringify(s.stages));
  assert.match(explainResult(s), /scored 90.0% on the hidden test \(target 80.0%\) and won 100/);
});

test("a refused entry is a failed run with the reason", () => {
  const events = fixture("run-r_11e5ac34.json");
  const s = summarizeRun("r_11e5ac34", events);
  assert.equal(s.bountyId, 9);
  assert.equal(s.result, "failed");
  assert.equal(s.stages.prepared, "done");
  assert.match(s.error!, /refused/);
  assert.match(explainResult(s), /Stopped by an error: Entry to bounty #9 refused/);
});

const ev = (id: number, type: string, data: Record<string, unknown>, run: string | null = "r1", at = 1000 + id): LiveRow => ({ id, agent: AGENT, run, type, at, data });

test("in-flight runs, waiting runs and the bounty's verdict", () => {
  const training = [ev(1, "status", { msg: "Bounty #3: Fix it", bounty: 3 }), ev(2, "train", { progress: 0.4, loss: 0.5, epoch: 1, of: 2 })];
  const active = summarizeRun("r1", training, 2000);
  assert.equal(active.result, "active");
  assert.equal(active.current, "training");
  assert.equal(active.stages.training, "active");
  assert.equal(summarizeRun("r1", training, 1000 + 11 * 60_000).result, "stopped");

  const submitted = [...training, ev(3, "chain", { msg: "Fix sealed and submitted: submission #2", submission: 2, tx: "ab" }), ev(4, "eval", { set: "hidden", score: 7000, eligible: false, target: 8000, regression: 10 })];
  const below = summarizeRun("r1", submitted, 5000);
  assert.equal(below.result, "below-target");
  assert.match(explainResult(below), /70.0% on the hidden test, below the 80.0% target/);

  const scoredOk = summarizeRun("r1", [...submitted.slice(0, 3), ev(4, "eval", { set: "hidden", score: 9000, eligible: true })], 5000);
  assert.equal(scoredOk.result, "waiting");
  const bounty = { status: "settled", winner: 7, owner: "GOWNER", reward: "1000000000", targetScore: 8000, title: "Fix it", modelUri: "hf://m/x", leaderScore: 9500, maxRegression: 200 } as unknown as Bounty;
  const lost = withBounty(scoredOk, bounty, AGENT);
  assert.equal(lost.result, "lost");
  assert.match(explainResult(lost, bounty), /Another fix scored higher: 95.0% against this fix's 90.0%/);
  assert.equal(withBounty(scoredOk, { ...bounty, winner: 2 }, AGENT).result, "won");

  const skipped = summarizeRun("r2", [ev(5, "think", { msg: "Skipping: model too big for this GPU" }, "r2")]);
  assert.equal(skipped.result, "skipped");
  assert.equal(explainResult(skipped), "Not entered: model too big for this GPU.");
});

test("grouping and durations", () => {
  const groups = groupRuns([ev(1, "act", {}, "a"), ev(2, "chain", {}, null), ev(3, "act", {}, "b"), ev(4, "act", {}, "a")]);
  assert.deepEqual([...groups.keys()], ["a", "b"]);
  assert.equal(groups.get("a")!.length, 2);
  assert.equal(formatDuration(51), "51s");
  assert.equal(formatDuration(250), "4m 10s");
  assert.equal(formatDuration(4800), "1h 20m");
  assert.equal(formatDuration(null), "—");
});

test("a run's console drops indexer lines that repeat its own transactions", async () => {
  const { runEvents } = await import("../src/lib/runs.ts");
  const all = [
    ev(1, "chain", { msg: "Entered bounty #4", tx: "aa", bounty: 4 }),
    ev(2, "chain", { msg: "Entered bounty #4 (fee 0.5 paid over x402)", tx: "aa", bounty: 4 }, null),
    ev(3, "chain", { msg: "Won bounty #4: paid 100", tx: "bb", bounty: 4 }, null),
    ev(4, "chain", { msg: "Entered bounty #5", tx: "cc", bounty: 5 }, null),
  ];
  assert.deepEqual(runEvents(all, { run: "r1", bountyId: 4 }).map((e) => e.id), [1, 3]);
});

test("levels explain what the next one needs", async () => {
  const { levelName, nextLevel } = await import("../src/lib/levels.ts");
  const stats = { entries: 9, submissions: 5, scored: 5, clean: 5, wins: 5, earned: "0" };
  assert.equal(levelName(1), "Stitcher");
  assert.deepEqual(nextLevel(1, stats), { name: "Tailor", needs: ["5 more wins"], progress: 2 / 7 });
  const lowRate = nextLevel(1, { ...stats, wins: 10, entries: 50 });
  assert.deepEqual(lowRate?.needs, ["win rate 25% (now 20%)"]);
  assert.equal(nextLevel(4, stats), null);
});

test("reads patch.json out of a fix archive packed by patchwork-seal", async () => {
  const { readFileSync } = await import("node:fs");
  const { listZip, readZipFile } = await import("../src/lib/zip.ts");
  const zip = new Uint8Array(readFileSync(new URL("./fixtures/config-patch-fix.zip", import.meta.url)));
  assert.deepEqual(listZip(zip).map((f) => f.name), ["README.md", "patch.json"]);
  const patch = JSON.parse(new TextDecoder().decode(readZipFile(zip, "patch.json")!));
  assert.equal(patch.type, "config_patch");
  assert.match(patch.system_prompt, /real newspaper/);
  assert.equal(readZipFile(zip, "missing.json"), null);
});

test("prompt search runs report candidates instead of a loss", async () => {
  const { summarizeRun } = await import("../src/lib/runs.ts");
  const s = summarizeRun("r9", [
    ev(1, "think", { msg: "Strategy prompt-fewshot: prompt_search on Qwen/Qwen2.5-0.5B-Instruct. Target 80.00%, regression limit 2.00%" }, "r9"),
    ev(2, "act", { msg: "Prompt search: 4 system prompts, then 4 sets" }, "r9"),
    ev(3, "train", { progress: 0.5, step: 1, steps: 2, score: 5366, best: 5366, candidate: "no system prompt" }, "r9"),
    ev(4, "train", { progress: 1, step: 2, steps: 2, score: 5333, best: 5366, candidate: "system prompt 1" }, "r9"),
    ev(5, "act", { msg: "Config patch saved: system prompt 1, 53.3% on the search set (0.3 KB) after 101s" }, "r9"),
  ], 10_000);
  assert.equal(s.method, "prompt_search");
  assert.deepEqual(s.training?.candidates.map((c) => c.label), ["no system prompt", "system prompt 1"]);
  assert.equal(s.training?.best, 5366);
  assert.equal(s.training?.seconds, 101);
  assert.equal(s.stages.training, "done");
});

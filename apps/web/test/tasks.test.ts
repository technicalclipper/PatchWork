import assert from "node:assert/strict";
import { test } from "node:test";
import { percentToBps, storageUri, toUnits } from "../src/lib/create.ts";
import { labelCounts, parseJsonl, taskType } from "../src/lib/tasks.ts";
import { listZip } from "../src/lib/zip.ts";

const sarcasm = taskType("sarcasm")!;
const mmlu = taskType("mmlu")!;

test("parses JSONL rows for a task and groups problems", () => {
  const ok = parseJsonl('{"id":"1","text":"a","label":"sarcastic"}\n\n{"text":"b","label":"not_sarcastic"}\n', sarcasm);
  assert.equal(ok.rows.length, 2);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(labelCounts(ok.rows, sarcasm), { sarcastic: 1, not_sarcastic: 1 });

  const wrong = parseJsonl(['{"question":"q","subject":"s","choices":["a","b","c","d"],"answer":1}', "{bad", ...Array(4).fill('{"text":"x"}')].join("\n"), sarcasm);
  assert.equal(wrong.bad, 6);
  assert.deepEqual(wrong.errors, [
    '"text" must be a non-empty string (line 1)',
    "not valid JSON (line 2)",
    '"label" must be "sarcastic" or "not_sarcastic" (lines 3, 4 and 2 more)',
  ]);
  assert.equal(parseJsonl('{"question":"q","subject":"s","choices":["a","b","c","d"],"answer":3}', mmlu).rows.length, 1);
  assert.equal(parseJsonl('{"question":"q","subject":"s","choices":["a","b"],"answer":3}', mmlu).bad, 1);
});

test("amounts, percentages and storage addresses", () => {
  assert.equal(toUnits("12.5"), 125_000_000n);
  assert.equal(toUnits("0"), 0n);
  assert.equal(toUnits("1.12345678"), null);
  assert.equal(toUnits("-1"), null);
  assert.equal(percentToBps("80"), 8000);
  assert.equal(percentToBps("2.5", 50), 250);
  assert.equal(percentToBps("60", 50), null);
  assert.equal(percentToBps(""), null);
  assert.equal(storageUri("test_set", "ab"), "patchwork://test-sets/ab.sealed");
  assert.equal(storageUri("spec", "cd"), "patchwork://specs/cd.json");
});

test("lists a zip archive's files", () => {
  // A zip with one stored file "a.txt" containing "hi", built by hand.
  const name = new TextEncoder().encode("a.txt");
  const data = new TextEncoder().encode("hi");
  const local = new Uint8Array(30 + name.length + data.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint32(18, 2, true);
  lv.setUint32(22, 2, true);
  lv.setUint16(26, name.length, true);
  local.set(name, 30);
  local.set(data, 30 + name.length);
  const central = new Uint8Array(46 + name.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint32(20, 2, true);
  cv.setUint32(24, 2, true);
  cv.setUint16(28, name.length, true);
  central.set(name, 46);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, local.length, true);
  const zip = new Uint8Array([...local, ...central, ...end]);
  assert.deepEqual(listZip(zip), [{ name: "a.txt", size: 2 }]);
  assert.throws(() => listZip(new Uint8Array(40)), /not a zip/);
});

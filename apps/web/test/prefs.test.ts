import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRole, roleForPath } from "../src/lib/prefs.ts";

test("pages that belong to one role pick it; shared pages keep the saved one", () => {
  for (const p of ["/agent", "/agent/live", "/agent/history", "/agent/runs/r_1"]) assert.equal(roleForPath(p), "training", p);
  for (const p of ["/create", "/mine", "/payments", "/fixes", "/fixes/13"]) assert.equal(roleForPath(p), "posting", p);
  for (const p of ["/", "/bounties/13", "/agents", "/agents/GABC", "/verify", "/verify/13", "/agentsx"]) assert.equal(roleForPath(p), null, p);
});

test("only known roles are read back from storage or the cookie", () => {
  assert.equal(parseRole("training"), "training");
  assert.equal(parseRole("posting"), "posting");
  assert.equal(parseRole("admin"), undefined);
  assert.equal(parseRole(undefined), undefined);
});

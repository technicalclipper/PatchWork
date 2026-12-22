import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  explorerUrl, formatAgo, formatAmount, formatBps, formatCountdown, formatDate, formatRegression,
  modelShortName, shorten, stellarKind,
} from "../src/lib/format.ts";

describe("format", () => {
  test("token amounts from 7-decimal units", () => {
    assert.equal(formatAmount("1000000000"), "100");
    assert.equal(formatAmount("5000000"), "0.5");
    assert.equal(formatAmount("7000000000"), "700");
    assert.equal(formatAmount("12345678901"), "1,234.57");
    assert.equal(formatAmount("12345678901", 7, 7), "1,234.5678901");
    assert.equal(formatAmount("99999"), "0.01");
    assert.equal(formatAmount("0"), "0");
    assert.equal(formatAmount(-5000000n), "−0.5");
  });

  test("scores and regressions", () => {
    assert.equal(formatBps(9000), "90.0%");
    assert.equal(formatBps(8050), "80.5%");
    // Regression is base minus patched: negative means the fix improved it.
    assert.equal(formatRegression(-50), "+0.5%");
    assert.equal(formatRegression(250), "−2.5%");
    assert.equal(formatRegression(0), "±0.0%");
  });

  test("ids and models", () => {
    const g = "GCRBUAEJ7GZP72C5EXBU4ZQXVJO4HHMMV3KKNXKWWVPNUUQKHZC5CAVJ";
    assert.equal(shorten(g), "GCRB…CAVJ");
    assert.equal(shorten("short"), "short");
    assert.equal(stellarKind(g), "account");
    assert.equal(stellarKind("CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH"), "contract");
    assert.equal(stellarKind("ab".repeat(32)), "tx");
    assert.equal(stellarKind("hello"), null);
    assert.equal(explorerUrl("tx", "ab"), "https://stellar.expert/explorer/testnet/tx/ab");
    assert.equal(modelShortName("hf://Qwen/Qwen2.5-0.5B-Instruct"), "Qwen2.5-0.5B-Instruct");
  });

  test("times", () => {
    assert.equal(formatCountdown(100, 100), "ended");
    assert.equal(formatCountdown(100 + 245, 100), "4m 05s");
    assert.equal(formatCountdown(100 + 3 * 3600 + 12 * 60, 100), "3h 12m");
    assert.equal(formatCountdown(100 + 2 * 86400 + 4 * 3600, 100), "2d 4h");
    assert.equal(formatAgo(1000, 1010), "just now");
    assert.equal(formatAgo(1000, 1000 + 300), "5m ago");
    assert.equal(formatAgo(1000, 1000 + 3 * 3600), "3h ago");
    assert.equal(formatDate(1797869082), "21 Dec 2026, 16:04 UTC");
  });
});

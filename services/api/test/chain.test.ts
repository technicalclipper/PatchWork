import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { contractErrorCode, decodeEvent, toBounty } from "../src/chain.ts";
import { AGENT, OWNER } from "./fakes.ts";

describe("chain decoding", () => {
  test("decodes a contract event as the RPC returns it", () => {
    const event = decodeEvent({
      id: "0026800978179207168-0000000001",
      ledger: 6240089,
      ledgerClosedAt: "2026-12-14T04:54:57Z",
      txHash: "a27bc664",
      topic: [
        xdr.ScVal.scvSymbol("score_posted"),
        nativeToScVal(4n, { type: "u64" }),
        new Address(AGENT).toScVal(),
      ],
      value: nativeToScVal(
        { clean: true, eligible: false, regression: -30, score: 9120, submission_id: 1 },
        { type: { regression: ["symbol", "i32"], score: ["symbol", "u32"], submission_id: ["symbol", "u32"] } },
      ),
    });
    assert.equal(event.type, "score_posted");
    assert.equal(event.bountyId, 4);
    assert.equal(event.account, AGENT);
    assert.deepEqual(event.data, { clean: true, eligible: false, regression: -30, score: 9120, submission_id: 1 });
  });

  test("bytes become hex and i128 amounts become strings", () => {
    const event = decodeEvent({
      id: "1-1",
      ledger: 1,
      ledgerClosedAt: "",
      txHash: "",
      topic: [xdr.ScVal.scvSymbol("revealed"), nativeToScVal(2n, { type: "u64" })],
      value: nativeToScVal({ salt: Buffer.alloc(32, 0xab), payout: 2_000_000_000n }, { type: { payout: ["symbol", "i128"] } }),
    });
    assert.equal(event.account, null);
    assert.equal(event.data.salt, "ab".repeat(32));
    assert.equal(event.data.payout, "2000000000");
  });

  test("bounty status enum and options", () => {
    const b = toBounty({
      id: 1n, owner: OWNER, reward: 10n, entry_fee: 0n, target_score: 8000, max_regression: 200,
      test_hash: new Uint8Array(32), model_uri: "m", spec_uri: "s", min_level: 0, deadline: 5n,
      owner_pubkey: new Uint8Array(32), created_at: 1n, status: ["Settled"], entry_count: 1,
      submission_count: 1, scored_count: 1, leader: 1, leader_score: 9000, winner: 1,
      owner_key: new Uint8Array([0xbe, 0xef]),
    });
    assert.equal(b.status, "Settled");
    assert.equal(b.winner, 1);
    assert.equal(b.ownerKey, "beef");
    assert.equal(b.reward, "10");
  });

  test("contract error codes are read from simulation errors", () => {
    assert.equal(contractErrorCode("HostError: Error(Contract, #13)\nEvent log ..."), 13);
    assert.equal(contractErrorCode("network down"), null);
  });
});

describe("withRetry", () => {
  test("retries RPC server errors and network failures, not other errors", async () => {
    const { withRetry } = await import("../src/chain.ts");
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls < 3) throw Object.assign(new Error("Request failed with status code 520"), { response: { status: 520 } });
      return "ok";
    };
    assert.equal(await withRetry(flaky, 4, 1), "ok");
    assert.equal(calls, 3);

    let badRequests = 0;
    await assert.rejects(
      withRetry(async () => {
        badRequests++;
        throw Object.assign(new Error("bad request"), { response: { status: 400 } });
      }, 4, 1),
      /bad request/,
    );
    assert.equal(badRequests, 1);

    let resets = 0;
    await assert.rejects(
      withRetry(async () => {
        resets++;
        throw new TypeError("fetch failed");
      }, 3, 1),
      /fetch failed/,
    );
    assert.equal(resets, 3);
  });
});

import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { ContractError, type ChainWriter } from "../src/chain.ts";
import { EntryGate, type Facilitator, type PaymentRecord } from "../src/entry.ts";
import { AGENT, FakeChain, NOW, OWNER, bounty } from "./fakes.ts";

const URL = "http://api.test/bounties/1/enter";

class FakeFacilitator implements Facilitator {
  verifyResult: VerifyResponse = { isValid: true, payer: AGENT };
  settleResult: SettleResponse = { success: true, transaction: "paytx", network: "stellar:testnet", payer: AGENT };
  settled = 0;
  async verify(): Promise<VerifyResponse> {
    return this.verifyResult;
  }
  async settle(): Promise<SettleResponse> {
    this.settled++;
    return this.settleResult;
  }
}

class FakeWriter implements ChainWriter {
  readonly address = OWNER;
  checkError: Error | null = null;
  registerErrors: Error[] = [];
  registered: string[] = [];
  async checkRegisterEntry(): Promise<void> {
    if (this.checkError) throw this.checkError;
  }
  async registerEntry(bountyId: number, agent: string): Promise<string> {
    const error = this.registerErrors.shift();
    if (error) throw error;
    this.registered.push(`${bountyId}/${agent}`);
    return "entrytx";
  }
}

describe("x402 entry gate", () => {
  let chain: FakeChain;
  let facilitator: FakeFacilitator;
  let writer: FakeWriter;
  let records: PaymentRecord[];
  let gate: EntryGate;

  beforeEach(() => {
    chain = new FakeChain();
    chain.addBounty(bounty(1, { entryFee: "5000000" }));
    facilitator = new FakeFacilitator();
    writer = new FakeWriter();
    records = [];
    gate = new EntryGate({
      chain,
      writer,
      facilitator,
      network: "stellar:testnet",
      now: () => NOW,
      record: (p) => records.push(p),
      retryDelayMs: 1,
    });
  });

  async function payment(overrides: Partial<PaymentRequirements> = {}): Promise<string> {
    const accepted = { ...(await gate.requirements(bounty(1, { entryFee: "5000000" }))), ...overrides };
    const payload: PaymentPayload = { x402Version: 2, accepted, payload: { transaction: "AAAA" } };
    return encodePaymentSignatureHeader(payload);
  }

  test("a failed config read is retried on the next request, not cached", async () => {
    const real = chain.getConfig.bind(chain);
    let calls = 0;
    chain.getConfig = async () => {
      calls++;
      if (calls === 1) throw new Error("Request failed with status code 520");
      return real();
    };
    gate = new EntryGate({ chain, writer, facilitator, network: "stellar:testnet", now: () => NOW, record: () => {} });
    await assert.rejects(gate.enter(1, URL, undefined), /520/);
    assert.equal((await gate.enter(1, URL, undefined)).status, 402);
    assert.equal((await gate.enter(1, URL, undefined)).status, 402);
    assert.equal(calls, 2);
  });

  test("without a payment, answers 402 with the entry fee", async () => {
    const result = await gate.enter(1, URL, undefined);
    assert.equal(result.status, 402);
    assert.ok(result.status === 402);
    const [req] = result.body.accepts;
    assert.equal(req?.amount, "5000000");
    assert.equal(req?.payTo, OWNER, "the treasury from get_config");
    assert.equal(req?.network, "stellar:testnet");
    assert.equal(req?.extra.areFeesSponsored, true);
    // The same body is in the PAYMENT-REQUIRED header for x402 clients.
    assert.deepEqual(decodePaymentRequiredHeader(result.headers["PAYMENT-REQUIRED"]!), result.body);
  });

  test("a valid payment is settled and the payer is registered", async () => {
    const result = await gate.enter(1, URL, await payment());
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { bountyId: 1, agent: AGENT, paymentTx: "paytx", entryTx: "entrytx" });
    assert.ok(result.headers?.["PAYMENT-RESPONSE"]);
    assert.deepEqual(writer.registered, [`1/${AGENT}`]);
    assert.deepEqual(records, [{ bountyId: 1, agent: AGENT, amount: "5000000", paymentTx: "paytx", entryTx: "entrytx", error: null }]);
  });

  test("a payment for a different amount or recipient is refused", async () => {
    for (const bad of [{ amount: "1" }, { payTo: AGENT }, { network: "stellar:pubnet" as const }]) {
      const result = await gate.enter(1, URL, await payment(bad));
      assert.equal(result.status, 402);
      assert.match(String(result.body.error), /does not match/);
    }
    assert.equal(facilitator.settled, 0);
  });

  test("a payment the facilitator rejects is not settled", async () => {
    facilitator.verifyResult = { isValid: false, invalidReason: "invalid_exact_stellar_payload_signature" };
    const result = await gate.enter(1, URL, await payment());
    assert.equal(result.status, 402);
    assert.match(String(result.body.error), /invalid_exact_stellar_payload_signature/);
    assert.equal(facilitator.settled, 0);
  });

  test("no money is taken when the entry would fail", async () => {
    for (const [code, status] of [[9, 409], [11, 403], [8, 409]] as const) {
      writer.checkError = new ContractError(code);
      const result = await gate.enter(1, URL, await payment());
      assert.equal(result.status, status);
    }
    assert.equal(facilitator.settled, 0);
    assert.deepEqual(records, []);
  });

  test("closed, missing and free bounties are refused before any payment", async () => {
    chain.addBounty(bounty(2, { deadline: NOW }));
    chain.addBounty(bounty(3, { status: "Settled" }));
    chain.addBounty(bounty(4, { entryFee: "0" }));
    assert.equal((await gate.enter(2, URL, undefined)).status, 409);
    assert.equal((await gate.enter(3, URL, undefined)).status, 409);
    assert.match(String(((await gate.enter(4, URL, undefined)).body as { error?: string }).error), /free to enter/);
    assert.equal((await gate.enter(99, URL, undefined)).status, 404);
  });

  test("a failed settlement is reported as 402", async () => {
    facilitator.settleResult = { success: false, transaction: "", network: "stellar:testnet", errorReason: "settle_exact_stellar_transaction_failed" };
    const result = await gate.enter(1, URL, await payment());
    assert.equal(result.status, 402);
    assert.deepEqual(writer.registered, []);
  });

  test("register_entry is retried, and a paid-but-not-entered payment is recorded", async () => {
    writer.registerErrors = [new Error("timeout")];
    assert.equal((await gate.enter(1, URL, await payment())).status, 200);

    writer.registerErrors = [new Error("a"), new Error("b"), new Error("c")];
    const result = await gate.enter(1, URL, await payment());
    assert.equal(result.status, 502);
    assert.equal(result.body.paymentTx, "paytx");
    assert.equal(records.at(-1)?.entryTx, null);
    assert.equal(records.at(-1)?.error, "c");
  });

  test("the same agent can't pay twice at once", async () => {
    let release!: () => void;
    writer.checkRegisterEntry = () => new Promise<void>((resolve) => (release = resolve));
    const first = gate.enter(1, URL, await payment());
    await new Promise((r) => setTimeout(r, 10));
    const second = await gate.enter(1, URL, await payment());
    assert.equal(second.status, 409);
    release();
    assert.equal((await first).status, 200);
    assert.equal(facilitator.settled, 1);
  });

  test("a garbage payment header is a 400", async () => {
    assert.equal((await gate.enter(1, URL, "not-base64-json")).status, 400);
  });
});

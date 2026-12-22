/**
 * Paid entry over x402 (`POST /bounties/:id/enter`).
 *
 *   1. No payment header: answer 402 with the bounty's entry fee as an x402
 *      "exact" payment (token = the contract's token, payTo = the treasury).
 *   2. With a PAYMENT-SIGNATURE header: verify the signed transfer, then check
 *      that `register_entry` would succeed for the payer (open, not entered,
 *      level high enough) BEFORE taking any money.
 *   3. Settle the transfer, then call `register_entry` as the evaluator.
 *
 * The agent is whoever signed the payment, so nobody can enter someone else.
 * The API runs the facilitator itself (fees are paid by the evaluator
 * account), so no third-party service is needed.
 */
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { ContractError, type ChainBounty, type ChainReader, type ChainWriter } from "./chain.ts";

export const X402_VERSION = 2;
/** How long a signed payment stays valid. Also the facilitator's settle poll budget. */
export const PAYMENT_TIMEOUT_SECONDS = 120;
const REGISTER_ATTEMPTS = 3;

/** The part of an x402 facilitator the gate uses; the Stellar "exact" scheme in production. */
export interface Facilitator {
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
}

export interface PaymentRecord {
  bountyId: number;
  agent: string;
  amount: string;
  paymentTx: string;
  entryTx: string | null;
  error: string | null;
}

export interface EntryGateOptions {
  chain: ChainReader;
  writer: ChainWriter;
  facilitator: Facilitator;
  /** CAIP-2 network, e.g. "stellar:testnet". */
  network: string;
  /** Unix seconds of ledger time. */
  now: () => number;
  /** Called after every settled payment, including ones whose entry failed. */
  record: (payment: PaymentRecord) => void;
  log?: (message: string) => void;
  /** Wait between register_entry retries (ms). */
  retryDelayMs?: number;
}

export type EntryResult =
  | { status: 402; headers: Record<string, string>; body: PaymentRequired }
  | { status: 400 | 403 | 404 | 409 | 502; headers?: Record<string, string>; body: { error: string; [key: string]: unknown } }
  | { status: 200; headers: Record<string, string>; body: { bountyId: number; agent: string; paymentTx: string; entryTx: string } };

/** Contract errors that mean "you can't enter this bounty", mapped to HTTP. */
const ENTRY_REFUSALS: Record<number, { status: 403 | 404 | 409; error: string }> = {
  1: { status: 404, error: "no such bounty" },
  8: { status: 409, error: "the bounty is closed" },
  9: { status: 409, error: "this agent already entered the bounty" },
  11: { status: 403, error: "the agent's level is below the bounty's minimum" },
  19: { status: 409, error: "the bounty is closed" },
};

export class EntryGate {
  private readonly o: EntryGateOptions;
  private config: Promise<{ token: string; treasury: string }> | null = null;
  /** bounty/agent pairs with a payment in flight, so one agent can't pay twice at once. */
  private readonly inFlight = new Set<string>();

  constructor(options: EntryGateOptions) {
    this.o = options;
  }

  /** The token and treasury, read once. A failed read is retried next time, not cached. */
  private chainConfig(): Promise<{ token: string; treasury: string }> {
    this.config ??= this.o.chain.getConfig().catch((error: unknown) => {
      this.config = null;
      throw error;
    });
    return this.config;
  }

  async requirements(bounty: ChainBounty): Promise<PaymentRequirements> {
    const { token, treasury } = await this.chainConfig();
    return {
      scheme: "exact",
      network: this.o.network as PaymentRequirements["network"],
      asset: token,
      amount: bounty.entryFee,
      payTo: treasury,
      maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS,
      extra: { areFeesSponsored: true },
    };
  }

  async enter(bountyId: number, resourceUrl: string, paymentHeader: string | undefined): Promise<EntryResult> {
    let bounty: ChainBounty;
    try {
      bounty = await this.o.chain.getBounty(bountyId);
    } catch (error) {
      if (error instanceof ContractError && error.code === 1) return { status: 404, body: { error: "no such bounty" } };
      throw error;
    }
    if (bounty.status !== "Open" || bounty.deadline <= this.o.now()) {
      return { status: 409, body: { error: "the bounty is closed" } };
    }
    if (BigInt(bounty.entryFee) === 0n) {
      return { status: 409, body: { error: "this bounty is free to enter: call enter(agent, bounty_id) on the contract" } };
    }

    const requirements = await this.requirements(bounty);
    const paymentRequired = (error?: string): EntryResult => {
      const body: PaymentRequired = {
        x402Version: X402_VERSION,
        ...(error ? { error } : {}),
        resource: { url: resourceUrl, description: `Entry to Patchwork bounty #${bountyId}`, mimeType: "application/json" },
        accepts: [requirements],
      };
      return { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(body) }, body };
    };

    if (!paymentHeader) return paymentRequired();

    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(paymentHeader);
    } catch {
      return { status: 400, body: { error: "PAYMENT-SIGNATURE header is not a valid x402 payment" } };
    }
    if (!sameRequirements(payload.accepted, requirements)) {
      return paymentRequired("the payment does not match this bounty's entry fee");
    }

    const verified = await this.o.facilitator.verify(payload, requirements);
    if (!verified.isValid || !verified.payer) {
      this.o.log?.(`entry to bounty #${bountyId} rejected: ${verified.invalidReason}${verified.invalidMessage ? ` (${verified.invalidMessage})` : ""}`);
      return paymentRequired(`payment rejected: ${verified.invalidReason ?? "no payer"}`);
    }
    const agent = verified.payer;

    const key = `${bountyId}/${agent}`;
    if (this.inFlight.has(key)) return { status: 409, body: { error: "an entry for this agent is already being processed" } };
    this.inFlight.add(key);
    try {
      // Check before taking the money.
      try {
        await this.o.writer.checkRegisterEntry(bountyId, agent);
      } catch (error) {
        const refusal = error instanceof ContractError ? ENTRY_REFUSALS[error.code] : undefined;
        if (refusal) return { status: refusal.status, body: { error: refusal.error } };
        throw error;
      }

      const settled = await this.o.facilitator.settle(payload, requirements);
      if (!settled.success) {
        return paymentRequired(`payment failed: ${settled.errorReason ?? "unknown"} ${settled.errorMessage ?? ""}`.trim());
      }
      const headers = { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settled) };
      this.o.log?.(`x402 entry fee paid: bounty ${bountyId} agent ${agent} tx ${settled.transaction}`);

      const entry = await this.register(bountyId, agent);
      this.o.record({
        bountyId,
        agent,
        amount: requirements.amount,
        paymentTx: settled.transaction,
        entryTx: entry.tx,
        error: entry.error,
      });
      if (!entry.tx) {
        // Paid but not entered: recorded for a manual register_entry.
        return {
          status: 502,
          headers,
          body: { error: `fee paid but register_entry failed: ${entry.error}`, paymentTx: settled.transaction },
        };
      }
      return { status: 200, headers, body: { bountyId, agent, paymentTx: settled.transaction, entryTx: entry.tx } };
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async register(bountyId: number, agent: string): Promise<{ tx: string | null; error: string | null }> {
    let lastError = "";
    for (let attempt = 1; attempt <= REGISTER_ATTEMPTS; attempt++) {
      try {
        return { tx: await this.o.writer.registerEntry(bountyId, agent), error: null };
      } catch (error) {
        lastError = (error as Error).message;
        // A contract refusal will not change on retry.
        if (error instanceof ContractError) break;
        this.o.log?.(`register_entry attempt ${attempt} failed: ${lastError}`);
        await new Promise((resolve) => setTimeout(resolve, (this.o.retryDelayMs ?? 2000) * attempt));
      }
    }
    return { tx: null, error: lastError };
  }
}

function sameRequirements(a: PaymentRequirements | undefined, b: PaymentRequirements): boolean {
  return (
    !!a &&
    a.scheme === b.scheme &&
    a.network === b.network &&
    a.asset === b.asset &&
    a.amount === b.amount &&
    a.payTo === b.payTo
  );
}

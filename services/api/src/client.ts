/**
 * Agent-side helpers: pay a bounty's entry fee over x402 and publish to the
 * live console. Used by `patchwork-api enter` / `live-demo` and as the
 * reference for the Python agent runner.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { x402Client } from "@x402/core/client";
import { x402HTTPClient } from "@x402/core/http";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import WebSocket from "ws";
import { signMessage } from "./auth.ts";

export interface EnterOptions {
  apiUrl: string;
  bountyId: number;
  keypair: Keypair;
  /** CAIP-2 network, e.g. "stellar:testnet". */
  network: string;
  rpcUrl: string;
  /** Refuse to pay more than this, in token units. */
  maxFee: bigint;
}

export interface EnterOutcome {
  status: number;
  body: Record<string, unknown>;
  /** Settlement details from the PAYMENT-RESPONSE header, when a payment was made. */
  settlement?: { transaction: string; payer?: string };
}

export async function enterBounty(o: EnterOptions): Promise<EnterOutcome> {
  const url = `${o.apiUrl}/bounties/${o.bountyId}/enter`;
  const first = await fetch(url, { method: "POST" });
  if (first.status !== 402) return { status: first.status, body: (await first.json()) as Record<string, unknown> };

  const signer = createEd25519Signer(o.keypair.secret(), o.network as `${string}:${string}`);
  const core = x402Client.fromConfig({
    schemes: [{ network: o.network as `${string}:${string}`, client: new ExactStellarScheme(signer, { url: o.rpcUrl }) }],
    // The entry fee is in the contract's token, which x402 doesn't know as a
    // default asset: allow it explicitly, capped at maxFee.
    spendControls: { allowedAssets: true, maxAmountPerPayment: false },
    policies: [(_version, reqs) => reqs.filter((r) => BigInt(r.amount) <= o.maxFee)],
  });
  const http = new x402HTTPClient(core);
  const required = http.getPaymentRequiredResponse((name) => first.headers.get(name), await first.json());
  if (!required.accepts.some((r) => BigInt(r.amount) <= o.maxFee)) {
    return { status: 402, body: { error: `entry fee is above the limit of ${o.maxFee} units`, accepts: required.accepts } };
  }
  const payment = await http.createPaymentPayload(required);
  const paid = await fetch(url, { method: "POST", headers: http.encodePaymentSignatureHeader(payment) });
  const body = (await paid.json()) as Record<string, unknown>;
  let settlement: EnterOutcome["settlement"];
  try {
    settlement = http.getPaymentSettleResponse((name) => paid.headers.get(name));
  } catch {
    settlement = undefined;
  }
  return { status: paid.status, body, ...(settlement ? { settlement } : {}) };
}

/** Opens an authenticated publisher connection to the agent's live console. */
export function openLive(apiUrl: string, keypair: Keypair): Promise<WebSocket> {
  const agent = keypair.publicKey();
  const ws = new WebSocket(`${apiUrl.replace(/^http/, "ws")}/live/${agent}/publish`);
  return new Promise((resolve, reject) => {
    ws.on("error", reject);
    ws.on("close", (code, reason) => reject(new Error(`live connection closed: ${code} ${reason}`)));
    ws.on("message", (data) => {
      const message = JSON.parse(String(data)) as { type: string; message?: string; error?: string };
      if (message.type === "challenge" && message.message) {
        ws.send(JSON.stringify({ signature: signMessage(keypair, message.message) }));
      } else if (message.type === "ready") {
        ws.removeAllListeners("close");
        ws.removeAllListeners("error");
        resolve(ws);
      }
    });
  });
}

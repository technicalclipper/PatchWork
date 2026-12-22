import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Contract, FeeBumpTransaction, Keypair, Networks, rpc, SorobanDataBuilder, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { feeBump, MAX_TX_FEE, prepareCall } from "../src/lib/soroban.ts";

const CONTRACT = "CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH";
const op = new Contract(CONTRACT).call("get_bounty");

/** A server whose simulation asks for `fee` stroops of resource fee. */
function server(fee: string): rpc.Server {
  const sim = {
    id: "1",
    latestLedger: 1,
    events: [],
    _parsed: true,
    minResourceFee: fee,
    transactionData: new SorobanDataBuilder().setResourceFee(BigInt(fee)),
    result: { auth: [], retval: undefined },
  };
  return { simulateTransaction: async () => sim } as unknown as rpc.Server;
}

test("a normal fee gives a plain transaction", async () => {
  const kp = Keypair.random();
  const p = await prepareCall(server("12086"), new Account(kp.publicKey(), "1"), op, { networkPassphrase: Networks.TESTNET, maxTime: 2e9 });
  assert.equal(p.kind, "plain");
  assert.equal(p.kind === "plain" && p.tx.fee, "12186");
});

test("a fee past 32 bits gives a zero-fee inner transaction and a fee bump that pays it", async () => {
  const kp = Keypair.random();
  const resource = 15_287_290_834n; // create_bounty on testnet, Dec 2026
  const p = await prepareCall(server(resource.toString()), new Account(kp.publicKey(), "1"), op, { networkPassphrase: Networks.TESTNET, maxTime: 2e9 });
  assert.equal(p.kind, "bump");
  if (p.kind !== "bump") return;
  assert.equal(p.inner.fee, "0");
  const env = p.inner.toEnvelope();
  assert.ok(env.type === "envelopeTypeTx" && env.value.tx.ext.type === "sorobanData");
  assert.equal(env.value.tx.ext.value.resourceFee, resource);
  p.inner.sign(kp);
  const bump = feeBump(p.inner, kp.publicKey(), p.inclusionFee, Networks.TESTNET);
  bump.sign(kp);
  assert.ok(BigInt(bump.fee) > BigInt(MAX_TX_FEE));
  assert.equal(BigInt(bump.fee), resource + 200n);
  const back = TransactionBuilder.fromXDR(bump.toXDR(), Networks.TESTNET);
  assert.ok(back instanceof FeeBumpTransaction);
  assert.ok((back as FeeBumpTransaction).innerTransaction instanceof Transaction);
});

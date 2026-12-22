import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Keypair, TransactionBuilder, type Horizon } from "@stellar/stellar-sdk";
import { Faucet, FaucetError, TESTNET_PASSPHRASE } from "../src/faucet.ts";

const issuer = Keypair.random();
const user = Keypair.random().publicKey();
const ASSET = `PWUSD:${issuer.publicKey()}`;

function horizon(balances: Record<string, unknown[] | null>, sent: string[]) {
  return {
    async loadAccount(id: string) {
      const b = balances[id];
      if (b === undefined || b === null) throw Object.assign(new Error("Not Found"), { response: { status: 404 } });
      return { accountId: () => id, sequenceNumber: () => "1", incrementSequenceNumber() {}, balances: b } as unknown as Horizon.AccountResponse;
    },
    async submitTransaction(tx: unknown) {
      const env = (tx as { toXDR(): string }).toXDR();
      const parsed = TransactionBuilder.fromXDR(env, TESTNET_PASSPHRASE) as unknown as { operations: { destination: string; amount: string }[] };
      sent.push(`${parsed.operations[0]!.destination}:${parsed.operations[0]!.amount}`);
      return { hash: "ab".repeat(32) } as unknown as Horizon.HorizonApi.SubmitTransactionResponse;
    },
  };
}

const trustline = [{ asset_code: "PWUSD", asset_issuer: issuer.publicKey(), balance: "0" }];

describe("testnet faucet", () => {
  test("sends the amount to an account that trusts the token, once a day", async () => {
    const sent: string[] = [];
    let now = 1_000_000;
    const faucet = new Faucet({
      issuer, asset: ASSET, amount: "1000", networkPassphrase: TESTNET_PASSPHRASE,
      horizon: horizon({ [user]: trustline, [issuer.publicKey()]: [] }, sent), now: () => now,
    });
    assert.deepEqual(await faucet.give(user), { tx: "ab".repeat(32), amount: "1000" });
    assert.deepEqual(sent, [`${user}:1000.0000000`]);
    await assert.rejects(faucet.give(user), (e: FaucetError) => e.code === "too_soon" && e.status === 429);
    now += 25 * 3_600_000;
    await faucet.give(user);
    assert.equal(sent.length, 2);
  });

  test("explains what the wallet must do first", async () => {
    const make = (b: Record<string, unknown[] | null>) =>
      new Faucet({ issuer, asset: ASSET, amount: "1", networkPassphrase: TESTNET_PASSPHRASE, horizon: horizon(b, []) });
    await assert.rejects(make({}).give(user), (e: FaucetError) => e.code === "no_account");
    await assert.rejects(make({ [user]: [] }).give(user), (e: FaucetError) => e.code === "no_trustline");
    await assert.rejects(make({}).give("nope"), (e: FaucetError) => e.code === "invalid");
  });

  test("refuses mainnet and a key that is not the issuer", () => {
    const h = horizon({}, []);
    assert.throws(() => new Faucet({ issuer, asset: ASSET, amount: "1", networkPassphrase: "Public Global Stellar Network ; September 2015", horizon: h }), /testnet/);
    assert.throws(() => new Faucet({ issuer: Keypair.random(), asset: ASSET, amount: "1", networkPassphrase: TESTNET_PASSPHRASE, horizon: h }), /issuer/);
  });
});

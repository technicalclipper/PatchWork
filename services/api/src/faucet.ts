/**
 * Testnet faucet for the demo token, so a fresh browser wallet can fund a
 * bounty. The bounty token is a Stellar asset contract over a classic asset,
 * so the wallet adds a trustline first (the web app does that with the
 * wallet); then the issuer sends it a fixed amount, once a day per address.
 *
 * Only on testnet, and only when FAUCET_SECRET (the issuer) is set.
 */
import { Asset, BASE_FEE, Horizon, Keypair, Operation, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const DAY_MS = 24 * 60 * 60 * 1000;

type FaucetCode = "invalid" | "no_account" | "no_trustline" | "too_soon" | "failed";

export class FaucetError extends Error {
  readonly status: 400 | 409 | 429 | 502;
  readonly code: FaucetCode;
  constructor(status: 400 | 409 | 429 | 502, message: string, code: FaucetCode) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface FaucetOptions {
  issuer: Keypair;
  /** "CODE:ISSUER". The issuer must be `issuer`. */
  asset: string;
  /** In whole tokens, e.g. "1000". */
  amount: string;
  networkPassphrase: string;
  horizon: Pick<Horizon.Server, "loadAccount" | "submitTransaction">;
  now?: () => number;
}

export interface FaucetInfo {
  asset: string;
  code: string;
  issuer: string;
  amount: string;
}

export class Faucet {
  private readonly asset: Asset;
  private readonly last = new Map<string, number>();
  private readonly inFlight = new Set<string>();

  private readonly o: FaucetOptions;

  constructor(o: FaucetOptions) {
    this.o = o;
    if (o.networkPassphrase !== TESTNET_PASSPHRASE) throw new Error("the faucet only runs on testnet");
    const [code, issuer] = o.asset.split(":");
    if (!code || !issuer || !StrKey.isValidEd25519PublicKey(issuer)) throw new Error(`bad faucet asset ${o.asset}`);
    if (issuer !== o.issuer.publicKey()) throw new Error("FAUCET_SECRET is not the asset's issuer");
    this.asset = new Asset(code, issuer);
  }

  info(): FaucetInfo {
    return { asset: this.o.asset, code: this.asset.getCode(), issuer: this.o.issuer.publicKey(), amount: this.o.amount };
  }

  async give(address: string): Promise<{ tx: string; amount: string }> {
    if (!StrKey.isValidEd25519PublicKey(address)) throw new FaucetError(400, "not a Stellar account address", "invalid");
    const now = (this.o.now ?? Date.now)();
    const last = this.last.get(address);
    if (last !== undefined && now - last < DAY_MS) {
      const hours = Math.ceil((DAY_MS - (now - last)) / 3_600_000);
      throw new FaucetError(429, `already sent today; try again in ${hours}h`, "too_soon");
    }
    if (this.inFlight.has(address)) throw new FaucetError(429, "a request for this address is in progress", "too_soon");
    this.inFlight.add(address);
    try {
      let account: Horizon.AccountResponse;
      try {
        account = await this.o.horizon.loadAccount(address);
      } catch (e) {
        if ((e as { response?: { status?: number } })?.response?.status === 404) {
          throw new FaucetError(409, "the account does not exist yet: fund it with testnet XLM (Friendbot) first", "no_account");
        }
        throw new FaucetError(502, "could not read the account from Horizon", "failed");
      }
      const trusts = account.balances.some(
        (b) => "asset_code" in b && b.asset_code === this.asset.getCode() && b.asset_issuer === this.asset.getIssuer(),
      );
      if (!trusts) throw new FaucetError(409, `add a trustline to ${this.asset.getCode()} first`, "no_trustline");

      const source = await this.o.horizon.loadAccount(this.o.issuer.publicKey());
      const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.o.networkPassphrase })
        .addOperation(Operation.payment({ destination: address, asset: this.asset, amount: this.o.amount }))
        .setTimeout(60)
        .build();
      tx.sign(this.o.issuer);
      try {
        const res = await this.o.horizon.submitTransaction(tx);
        this.last.set(address, now);
        return { tx: res.hash, amount: this.o.amount };
      } catch {
        throw new FaucetError(502, "the payment was not accepted by the network", "failed");
      }
    } finally {
      this.inFlight.delete(address);
    }
  }
}

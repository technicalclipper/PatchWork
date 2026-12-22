/**
 * Preparing a contract call so it can pay any fee.
 *
 * A transaction's own fee field is 32 bits: at most 4,294,967,295 stroops
 * (about 429 XLM). Storage rent on a busy network can cost more, and the SDK's
 * prepareTransaction then fails. Like the Stellar CLI, such a call goes in a
 * fee bump instead: the inner transaction declares fee 0 and carries the real
 * resource fee in its Soroban data (64 bits); the fee bump pays both.
 */

import { FeeBumpTransaction, rpc, SorobanDataBuilder, Transaction, TransactionBuilder, type Account, type xdr } from "@stellar/stellar-sdk";

export const MAX_TX_FEE = 4_294_967_295;

export type Prepared =
  | { kind: "plain"; tx: Transaction; fee: bigint; simulation: rpc.Api.SimulateTransactionSuccessResponse }
  | { kind: "bump"; inner: Transaction; fee: bigint; inclusionFee: number; simulation: rpc.Api.SimulateTransactionSuccessResponse };

/** Simulates `op` from `source` and assembles it, as a plain transaction or a fee-bump inner. */
export async function prepareCall(
  server: rpc.Server,
  source: Account,
  op: xdr.Operation,
  opts: { networkPassphrase: string; maxTime: number; inclusionFee?: number },
): Promise<Prepared> {
  const inclusionFee = opts.inclusionFee ?? 100;
  const raw = new TransactionBuilder(source, { fee: String(inclusionFee), networkPassphrase: opts.networkPassphrase, timebounds: { minTime: 0, maxTime: opts.maxTime } })
    .addOperation(op)
    .build();
  const sim = await server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  if (rpc.Api.isSimulationRestore(sim)) throw new Error("the contract's data has expired and must be restored first");
  const resourceFee = BigInt(sim.minResourceFee);
  const fee = resourceFee + BigInt(inclusionFee);
  if (fee <= BigInt(MAX_TX_FEE)) {
    return { kind: "plain", tx: rpc.assembleTransaction(raw, sim).build(), fee, simulation: sim };
  }
  return { kind: "bump", inner: zeroFeeInner(raw, sim, opts.networkPassphrase), fee: fee + BigInt(inclusionFee), inclusionFee, simulation: sim };
}

/**
 * The assembled transaction with fee 0 and the full resource fee in its
 * Soroban data. The SDK's builder refuses totals past 32 bits, so it is
 * assembled with a zero resource fee and the real one written back.
 */
function zeroFeeInner(raw: Transaction, sim: rpc.Api.SimulateTransactionSuccessResponse, networkPassphrase: string): Transaction {
  const zero = new SorobanDataBuilder(sim.transactionData.build().toXDR()).setResourceFee(0);
  const env = rpc.assembleTransaction(raw, { ...sim, minResourceFee: "0", transactionData: zero }).build().toEnvelope();
  if (env.type !== "envelopeTypeTx" || env.value.tx.ext.type !== "sorobanData") throw new Error("expected a Soroban transaction");
  (env.value.tx as { fee: number }).fee = 0;
  (env.value.tx.ext.value as { resourceFee: bigint }).resourceFee = BigInt(sim.minResourceFee);
  return new Transaction(env, networkPassphrase);
}

/** The fee bump around a signed inner transaction, paid by `feeSource`. */
export function feeBump(inner: Transaction, feeSource: string, inclusionFee: number, networkPassphrase: string): FeeBumpTransaction {
  return TransactionBuilder.buildFeeBumpTransaction(feeSource, String(inclusionFee), inner, networkPassphrase);
}

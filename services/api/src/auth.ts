/**
 * Signed requests and the evaluator's secret key.
 *
 * Callers prove they control a Stellar account by signing a short message
 * with SEP-53 (`sha256("Stellar Signed Message:\n" + message)`), the format
 * wallets such as Freighter use for `signMessage`. The Python agent signs
 * the same way with stellar_sdk's Keypair.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

export function uploadMessage(kind: string, sha256: string, size: number, bountyId: number | null): string {
  return `patchwork:upload:${kind}:${sha256}:${size}:${bountyId ?? 0}`;
}

/**
 * One signature for several files (an owner's bounty files, uploaded
 * together): "patchwork:uploads:<kind>:<sha256>:<size>,<kind>:<sha256>:<size>,...".
 */
export function batchUploadMessage(files: { kind: string; sha256: string; size: number }[]): string {
  return `patchwork:uploads:${files.map((f) => `${f.kind}:${f.sha256}:${f.size}`).join(",")}`;
}

export function liveMessage(agent: string, nonce: string): string {
  return `patchwork:live:${agent}:${nonce}`;
}

/** True if `signature` (base64) is `address`'s SEP-53 signature of `message`. */
export function verifySigned(address: string, message: string, signature: string): boolean {
  if (!StrKey.isValidEd25519PublicKey(address)) return false;
  let raw: Buffer;
  try {
    raw = Buffer.from(signature, "base64");
  } catch {
    return false;
  }
  if (raw.length !== 64) return false;
  return Keypair.fromPublicKey(address).verifyMessage(message, raw);
}

export function signMessage(keypair: Keypair, message: string): string {
  return Buffer.from(keypair.signMessage(message)).toString("base64");
}

/** A raw `S...` secret, or the name of a Stellar CLI identity (`stellar keys secret <name>`). */
export async function resolveKeypair(value: string): Promise<Keypair> {
  if (StrKey.isValidEd25519SecretSeed(value)) return Keypair.fromSecret(value);
  const { stdout } = await promisify(execFile)("stellar", ["keys", "secret", value], { windowsHide: true });
  const secret = stdout.trim();
  if (!StrKey.isValidEd25519SecretSeed(secret)) throw new Error(`stellar keys secret ${value} did not return a secret key`);
  return Keypair.fromSecret(secret);
}

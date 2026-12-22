/**
 * The owner's side of Patchwork's encryption, in the browser, compatible
 * with packages/patchwork-seal (libsodium):
 *
 * - The owner's X25519 key pair: the winning fix's key is sealed to it.
 * - The hidden test set, sealed to the evaluator: 32-byte salt, then the
 *   test set, in one libsodium sealed box. Only the evaluator can open it.
 * - The test-set commitment: sha256(test set ‖ salt), stored on-chain.
 * - Opening a delivered fix: open the sealed fix key with the owner's
 *   secret, decrypt the blob (nonce ‖ XSalsa20-Poly1305 ciphertext) and
 *   check sha256(archive) against the on-chain fix hash.
 *
 * Works in the browser and under Node (tests).
 */
import sodium from "libsodium-wrappers";

export const SALT_BYTES = 32;

async function ready(): Promise<typeof sodium> {
  await sodium.ready;
  return sodium;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (!/^([0-9a-f]{2})*$/.test(clean)) throw new Error("not a hex string");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return toHex(new Uint8Array(digest));
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export interface OwnerKey {
  publicKey: string;
  secretKey: string;
}

/** A new X25519 key pair for receiving the winning fix (hex). */
export async function generateOwnerKey(): Promise<OwnerKey> {
  const s = await ready();
  const kp = s.crypto_box_keypair();
  return { publicKey: toHex(kp.publicKey), secretKey: toHex(kp.privateKey) };
}

/** The public key for a secret (hex in, hex out). */
export async function ownerPublicKey(secretHex: string): Promise<string> {
  const s = await ready();
  return toHex(s.crypto_scalarmult_base(fromHex(secretHex)));
}

/** sha256(test set ‖ salt), hex: the bounty's on-chain test_hash. */
export function testCommitment(test: Uint8Array, salt: Uint8Array): Promise<string> {
  return sha256Hex(concat(test, salt));
}

/** Seals salt ‖ test set to the evaluator's X25519 key (hex). */
export async function sealTestSet(test: Uint8Array, salt: Uint8Array, evaluatorPublicHex: string): Promise<Uint8Array> {
  if (salt.length !== SALT_BYTES) throw new Error(`salt must be ${SALT_BYTES} bytes`);
  const s = await ready();
  return s.crypto_box_seal(concat(salt, test), fromHex(evaluatorPublicHex));
}

export class OpenFixError extends Error {}

/**
 * Opens a delivered fix: the sealed key from the settled bounty (hex), the
 * encrypted blob, and the owner's secret (hex). Returns the adapter archive
 * (a zip) after checking it against the on-chain fix hash.
 */
export async function openFix(blob: Uint8Array, sealedKeyHex: string, ownerSecretHex: string, fixHash: string): Promise<Uint8Array> {
  const s = await ready();
  const secret = fromHex(ownerSecretHex);
  if (secret.length !== 32) throw new OpenFixError("the owner key must be 32 bytes (64 hex characters)");
  const pub = s.crypto_scalarmult_base(secret);
  let key: Uint8Array;
  try {
    key = s.crypto_box_seal_open(fromHex(sealedKeyHex), pub, secret);
  } catch {
    throw new OpenFixError("this owner key cannot open the fix: it is not the key the bounty was created with");
  }
  if (blob.length < s.crypto_secretbox_NONCEBYTES + s.crypto_secretbox_MACBYTES) throw new OpenFixError("the fix blob is too short");
  let archive: Uint8Array;
  try {
    archive = s.crypto_secretbox_open_easy(
      blob.subarray(s.crypto_secretbox_NONCEBYTES),
      blob.subarray(0, s.crypto_secretbox_NONCEBYTES),
      key,
    );
  } catch {
    throw new OpenFixError("the fix could not be decrypted: the blob is damaged or not this fix");
  }
  const actual = await sha256Hex(archive);
  if (actual !== fixHash.toLowerCase()) throw new OpenFixError(`fix hash mismatch: on-chain ${fixHash}, archive ${actual}`);
  return archive;
}

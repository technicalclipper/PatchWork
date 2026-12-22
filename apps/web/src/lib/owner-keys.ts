/**
 * Owner keys kept in this browser. Each bounty has its own X25519 key; the
 * winning fix's key is sealed to it. The secret never leaves the browser,
 * except as the key file the owner downloads when creating the bounty (the
 * same format as `patchwork-seal keygen`: hex and a newline).
 */
const STORE = "patchwork.ownerKeys";

export interface StoredKey {
  publicKey: string;
  secretKey: string;
  bountyId?: number;
  createdAt: number;
}

function read(): Record<string, StoredKey> {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}") as Record<string, StoredKey>;
  } catch {
    return {};
  }
}

export function saveOwnerKey(key: { publicKey: string; secretKey: string }, bountyId?: number): void {
  const all = read();
  all[key.publicKey] = { ...all[key.publicKey], ...key, ...(bountyId ? { bountyId } : {}), createdAt: all[key.publicKey]?.createdAt ?? Date.now() };
  localStorage.setItem(STORE, JSON.stringify(all));
}

/** The secret for a bounty's owner public key, if this browser has it. */
export function findOwnerKey(publicKey: string | null | undefined): StoredKey | null {
  if (!publicKey) return null;
  return read()[publicKey.toLowerCase()] ?? null;
}

export function keyFileName(publicKey: string, bountyId?: number): string {
  return bountyId ? `patchwork-bounty-${bountyId}-owner.key` : `patchwork-owner-${publicKey.slice(0, 8)}.key`;
}

/** Saves the secret as a file (hex + newline), as `patchwork-seal keygen` writes it. */
export function downloadKeyFile(key: { publicKey: string; secretKey: string }, bountyId?: number): void {
  downloadBytes(new TextEncoder().encode(`${key.secretKey}\n`), keyFileName(key.publicKey, bountyId), "text/plain");
}

export function downloadBytes(bytes: Uint8Array, name: string, type = "application/octet-stream"): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads a key file or pasted text: 64 hex characters. */
export function parseKeyText(text: string): string | null {
  const hex = text.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

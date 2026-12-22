/**
 * Formatting for amounts, scores, hashes and times. Pure functions: the
 * tests in test/format.test.ts run them under plain Node.
 */

/** Token amounts are integers in the token's smallest unit (7 decimals on Stellar). */
export const TOKEN_DECIMALS = 7;

/** "1000000000" → "100", "5000000" → "0.5", "12345678901" → "1,234.5678901". */
export function formatAmount(units: string | bigint | number, decimals = TOKEN_DECIMALS, maxFraction = 2): string {
  const n = BigInt(units);
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  if (fraction.length > maxFraction) {
    // Round half up at maxFraction digits.
    const scaled = abs * 10n ** BigInt(maxFraction);
    const rounded = (scaled + base / 2n) / base;
    const w = rounded / 10n ** BigInt(maxFraction);
    const f = (rounded % 10n ** BigInt(maxFraction)).toString().padStart(maxFraction, "0").replace(/0+$/, "");
    return `${negative ? "−" : ""}${groupThousands(w)}${f ? `.${f}` : ""}`;
  }
  return `${negative ? "−" : ""}${groupThousands(whole)}${fraction ? `.${fraction}` : ""}`;
}

function groupThousands(n: bigint): string {
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Basis points as a percentage: 9000 → "90.0%", 8050 → "80.5%". */
export function formatBps(bps: number, digits = 1): string {
  return `${(bps / 100).toFixed(digits)}%`;
}

/**
 * A regression in basis points (base minus patched; positive is worse) as a
 * signed change in the general-knowledge score: 50 → "−0.5%", −50 → "+0.5%".
 */
export function formatRegression(bps: number): string {
  if (bps === 0) return "±0.0%";
  const change = -bps / 100;
  return `${change > 0 ? "+" : "−"}${Math.abs(change).toFixed(1)}%`;
}

/** "GCRBUAEJ…CAVJ"-style shortening for keys, contract IDs and hashes. */
export function shorten(value: string, head = 4, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** "Qwen/Qwen2.5-0.5B-Instruct" from "hf://Qwen/Qwen2.5-0.5B-Instruct". */
export function modelName(uri: string): string {
  return uri.replace(/^hf:\/\//, "");
}

/** The short model name: "Qwen2.5-0.5B-Instruct". */
export function modelShortName(uri: string): string {
  const name = modelName(uri);
  return name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
}

/** Time left as "2d 4h", "3h 12m", "4m 05s" or "ended". Seconds in, both unix. */
export function formatCountdown(deadline: number, now: number): string {
  let left = Math.floor(deadline - now);
  if (left <= 0) return "ended";
  const d = Math.floor(left / 86400);
  left -= d * 86400;
  const h = Math.floor(left / 3600);
  left -= h * 3600;
  const m = Math.floor(left / 60);
  const s = left - m * 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

/** "just now", "5m ago", "3h ago", "2d ago", then a date. */
export function formatAgo(when: number, now: number): string {
  const diff = Math.max(0, Math.floor(now - when));
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  if (diff < 7 * 86400) return `${Math.round(diff / 86400)}d ago`;
  return formatDate(when);
}

/** "21 Dec 2026, 16:05 UTC". */
export function formatDate(when: number): string {
  const d = new Date(when * 1000);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

export type ExplorerNetwork = "testnet" | "public";

/** Stellar Expert links for transactions, accounts and contracts. */
export function explorerUrl(kind: "tx" | "account" | "contract", id: string, network: ExplorerNetwork = "testnet"): string {
  return `https://stellar.expert/explorer/${network}/${kind}/${id}`;
}

/** What kind of Stellar ID a string is, for linking. */
export function stellarKind(id: string): "account" | "contract" | "tx" | null {
  if (/^G[A-Z2-7]{55}$/.test(id)) return "account";
  if (/^C[A-Z2-7]{55}$/.test(id)) return "contract";
  if (/^[0-9a-f]{64}$/i.test(id)) return "tx";
  return null;
}

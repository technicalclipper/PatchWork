/**
 * Server-side reads from the Patchwork API. Pages render on the server, so
 * the browser never needs CORS or the API's address.
 */
import type { AgentPublic, BountyDetail, BountyList, BountyStatus, Config, LeaderboardItem, ScoreReport, Stats } from "./types.ts";

// On Vercel the snapshot API is this app's own /api route, reached at the production address.
const HOSTED = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/api` : undefined;
export const API_URL = (process.env.API_URL ?? HOSTED ?? "http://localhost:8787").replace(/\/$/, "");

export class ApiUnavailable extends Error {
  constructor(public readonly url: string, cause: unknown) {
    super(`The Patchwork API at ${url} is not reachable`, { cause });
  }
}

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

async function get<T>(path: string, init?: { revalidate?: number }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      // Fresh on every request: bounties change with each ledger.
      ...(init?.revalidate ? { next: { revalidate: init.revalidate } } : { cache: "no-store" }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new ApiUnavailable(API_URL, e);
  }
  if (!res.ok) {
    let message = res.statusText;
    try {
      message = ((await res.json()) as { error?: string }).error ?? message;
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export type ListStatus = BountyStatus | "all";
export type ListSort = "newest" | "reward" | "deadline";

export function listBounties(q: { status?: ListStatus; sort?: ListSort; type?: string; limit?: number } = {}) {
  const params = new URLSearchParams();
  if (q.status) params.set("status", q.status);
  if (q.sort) params.set("sort", q.sort);
  if (q.type) params.set("type", q.type);
  params.set("limit", String(q.limit ?? 50));
  return get<BountyList>(`/bounties?${params}`);
}

export async function getBounty(id: number): Promise<BountyDetail | null> {
  try {
    return await get<BountyDetail>(`/bounties/${id}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export const getStats = () => get<Stats>("/stats");
export const getLeaderboard = () => get<{ items: LeaderboardItem[] }>("/agents");

/** An agent's public profile, or null if the address is not valid. */
export async function getAgentProfile(address: string): Promise<AgentPublic | null> {
  try {
    return await get<AgentPublic>(`/agents/${encodeURIComponent(address)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) return null;
    throw e;
  }
}
export const getConfig = () => get<Config>("/config", { revalidate: 300 });

/** The evaluator's published report, or null if it has none (yet). */
export async function getReport(url: string | null): Promise<ScoreReport | null> {
  if (!url) return null;
  // Reports are served under the API's /files; fetch by path so a different
  // public URL (behind a proxy) still resolves on the server.
  const path = url.includes("/files/") ? url.slice(url.indexOf("/files/")) : null;
  if (!path) return null;
  try {
    return await get<ScoreReport>(path, { revalidate: 60 });
  } catch {
    return null;
  }
}

export const TOKEN_SYMBOL = process.env.NEXT_PUBLIC_TOKEN_SYMBOL ?? "PWUSD";
export const EXPLORER_NETWORK = (process.env.NEXT_PUBLIC_EXPLORER_NETWORK ?? "testnet") as "testnet" | "public";

/**
 * Bounty specs: the public description an owner points to with `spec_uri`
 * (failure description, task, scorer, public examples). Fetched once per
 * bounty and cached in the database for listing and filtering.
 */
import { z } from "zod";
import type { SpecSummary } from "./db.ts";
import { Storage } from "./storage.ts";

export const MAX_SPEC_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

/** Only the fields the API indexes; everything else is passed through as-is. */
export const SpecSchema = z.looseObject({
  title: z.string().min(1).max(200),
  task: z.string().min(1).max(64).optional(),
  failure: z.string().max(5000).optional(),
});

export interface LoadedSpec {
  spec: Record<string, unknown> | null;
  summary: SpecSummary;
  error: string | null;
}

export type SpecFetcher = (uri: string) => Promise<string>;

export function storageFetcher(storage: Storage): SpecFetcher {
  return async (uri) => {
    const path = Storage.pathOf(uri);
    if (path !== null) return storage.readText(path, MAX_SPEC_BYTES);
    if (uri.startsWith("https://")) return fetchText(uri);
    throw new Error(`unsupported spec URI scheme: ${uri}`);
  };
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "follow" });
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_SPEC_BYTES) throw new Error(`spec is larger than ${MAX_SPEC_BYTES} bytes`);
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_SPEC_BYTES) throw new Error(`spec is larger than ${MAX_SPEC_BYTES} bytes`);
  return text;
}

export async function loadSpec(uri: string, fetcher: SpecFetcher): Promise<LoadedSpec> {
  try {
    const raw: unknown = JSON.parse(await fetcher(uri));
    const parsed = SpecSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`spec is invalid: ${issue ? `${issue.path.join(".") || "root"}: ${issue.message}` : "unknown"}`);
    }
    return {
      spec: parsed.data,
      summary: { title: parsed.data.title, task: parsed.data.task ?? null },
      error: null,
    };
  } catch (error) {
    return { spec: null, summary: { title: null, task: null }, error: (error as Error).message };
  }
}

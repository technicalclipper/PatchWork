/**
 * HTTP routes. Reads are free; entering a bounty is paid over x402
 * (see entry.ts); uploads need a signed request. The live-console
 * WebSocket is in live.ts.
 */
import { Readable } from "node:stream";
import { StrKey } from "@stellar/stellar-sdk";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { batchUploadMessage, uploadMessage, verifySigned } from "./auth.ts";
import { ContractError, type AgentStats, type ChainConfig, type ChainReader, type ChainSubmission } from "./chain.ts";
import { effectiveStatus, type BountyRow, type Db } from "./db.ts";
import type { EntryGate } from "./entry.ts";
import { FaucetError, type Faucet } from "./faucet.ts";
import type { LiveHub } from "./live.ts";
import { reputation, RULES, type ReputationInput } from "./reputation.ts";
import type { Indexer } from "./indexer.ts";
import { contentTypeFor, KINDS, Storage, StorageError, UPLOAD_TTL_SECONDS, type KindName } from "./storage.ts";

export const TOKEN_DECIMALS = 7;

export interface AppDeps {
  db: Db;
  chain: ChainReader;
  indexer: Indexer;
  storage: Storage;
  /** Missing when no evaluator key is configured: paid entry is then switched off. */
  entry?: EntryGate | undefined;
  /** Testnet token faucet; missing when FAUCET_SECRET is not set. */
  faucet?: Faucet | undefined;
  /** The live relay, for runner presence. */
  live?: Pick<LiveHub, "online"> | undefined;
  settings: {
    publicUrl: string;
    webOrigin: string;
    contractId: string;
    networkPassphrase: string;
    rpcUrl: string;
    evaluatorSealKey: string;
    /** CAIP-2 id used for x402 payments, e.g. "stellar:testnet". */
    x402Network: string;
    /** Horizon, for classic account reads (balances, trustlines) in the web app. */
    horizonUrl?: string;
  };
}

/** Bytes each signer may be granted per UTC day (each file counted once). */
export const DAILY_UPLOAD_QUOTA = 2 * 1024 * 1024 * 1024;

type ErrorStatus = 400 | 401 | 403 | 404 | 429 | 502 | 503;

class HttpError extends Error {
  readonly status: ErrorStatus;
  constructor(status: ErrorStatus, message: string) {
    super(message);
    this.status = status;
  }
}

/** "12.5" -> 125000000n with 7 decimals. */
export function parseAmount(value: string, decimals = TOKEN_DECIMALS): bigint {
  const match = /^(\d{1,30})(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new HttpError(400, `invalid amount: ${value}`);
  const [, whole = "0", fraction = ""] = match;
  if (fraction.length > decimals) throw new HttpError(400, `amount has more than ${decimals} decimals`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

function isAddress(value: string): boolean {
  return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);
}

const ListQuery = z.object({
  status: z.enum(["open", "scoring", "settled", "refunded", "all"]).default("open"),
  type: z.string().max(64).optional(),
  min_reward: z.string().optional(),
  owner: z.string().optional(),
  sort: z.enum(["newest", "reward", "deadline"]).default("newest"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const ActivityQuery = z.object({
  bounty: z.coerce.number().int().positive().optional(),
  account: z.string().optional(),
  /** Events on any bounty this address owns. */
  owner: z.string().optional(),
  /** Comma-separated event types, e.g. "bounty_created,settled,refunded". */
  types: z.string().max(200).optional(),
  before: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const UploadRequest = z.object({
  kind: z.enum(Object.keys(KINDS) as [KindName, ...KindName[]]),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex characters"),
  size: z.number().int().positive(),
  /** The signer: an owner uploading bounty files, or an agent uploading a fix. */
  address: z.string(),
  /** SEP-53 signature (base64) of uploadMessage(kind, sha256, size, bountyId). */
  signature: z.string().max(200),
  /** Required for fixes: the signer must have entered this bounty. */
  bountyId: z.number().int().positive().optional(),
});

const BatchUploadRequest = z.object({
  address: z.string(),
  /** SEP-53 signature (base64) of batchUploadMessage(files). */
  signature: z.string().max(200),
  /** Bounty files: not fixes, which need an entry and go one at a time. */
  files: z
    .array(
      z.object({
        kind: z.enum(Object.keys(KINDS).filter((k) => k !== "fix") as [KindName, ...KindName[]]),
        sha256: z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex characters"),
        size: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(8),
});

const LiveQuery = z.object({
  run: z.string().max(64).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new HttpError(400, issue ? `${issue.path.join(".") || "request"}: ${issue.message}` : "invalid request");
  }
  return result.data;
}

export function createApp(deps: AppDeps): Hono {
  const { db, chain, indexer, storage, settings, live } = deps;
  const app = new Hono();

  const fileUrl = (uri: string): string | null => {
    const path = Storage.pathOf(uri);
    return path === null ? null : `${settings.publicUrl}/files/${path}`;
  };

  const bountyView = (b: BountyRow, now: number) => ({
    id: b.id,
    title: b.title,
    task: b.task,
    status: effectiveStatus(b.status, b.deadline, now),
    owner: b.owner,
    reward: b.reward,
    entryFee: b.entryFee,
    targetScore: b.targetScore,
    maxRegression: b.maxRegression,
    minLevel: b.minLevel,
    deadline: b.deadline,
    createdAt: b.createdAt,
    entryCount: b.entryCount,
    submissionCount: b.submissionCount,
    scoredCount: b.scoredCount,
    leader: b.leader,
    leaderScore: b.leaderScore,
    winner: b.winner,
    modelUri: b.modelUri,
    specUri: b.specUri,
    specUrl: fileUrl(b.specUri),
    testHash: b.testHash,
  });

  const submissionView = (s: ChainSubmission) => ({
    bountyId: s.bountyId,
    id: s.id,
    agent: s.agent,
    fixHash: s.fixHash,
    blobUri: s.blobUri,
    blobUrl: fileUrl(s.blobUri),
    submittedAt: s.submittedAt,
    score: s.score,
    regression: s.regression,
    clean: s.clean,
    eligible: s.eligible,
    // The evaluator's public score report, once it has posted the score.
    reportUrl: storage.exists(reportPath(s)) ? `${settings.publicUrl}/files/${reportPath(s)}` : null,
  });
  const reportPath = (s: ChainSubmission) => `reports/${s.bountyId}-${s.id}.json`;

  let configCache: ChainConfig | null = null;
  const agentCache = new Map<string, { at: number; stats: AgentStats; level: number }>();

  app.use("*", cors({ origin: settings.webOrigin, allowMethods: ["GET", "POST", "PUT", "OPTIONS"] }));

  app.onError((error, c) => {
    if (error instanceof HttpError || error instanceof StorageError) {
      return c.json({ error: error.message }, error.status);
    }
    if (error instanceof SyntaxError) return c.json({ error: "request body is not valid JSON" }, 400);
    console.error(error);
    return c.json({ error: "internal error" }, 500);
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));

  // ---- service info -------------------------------------------------------

  app.get("/health", (c) => {
    const cursor = db.getMeta("events_cursor");
    return c.json({
      ok: true,
      ledger: Number(db.getMeta("ledger_seq") ?? 0),
      ledgerTime: indexer.ledgerTime(),
      indexedTo: cursor ? Number(BigInt(cursor.split("-")[0] ?? "0") >> 32n) : null,
    });
  });

  app.get("/config", async (c) => {
    configCache ??= await chain.getConfig();
    return c.json({
      networkPassphrase: settings.networkPassphrase,
      rpcUrl: settings.rpcUrl,
      horizonUrl: settings.horizonUrl ?? null,
      contractId: settings.contractId,
      token: { contractId: configCache.token, decimals: TOKEN_DECIMALS },
      evaluator: configCache.evaluator,
      treasury: configCache.treasury,
      evaluatorSealKey: settings.evaluatorSealKey,
      x402: {
        enabled: deps.entry !== undefined,
        network: settings.x402Network,
        scheme: "exact",
        asset: configCache.token,
        payTo: configCache.treasury,
        enter: `${settings.publicUrl}/bounties/{id}/enter`,
      },
      live: {
        watch: `${settings.publicUrl.replace(/^http/, "ws")}/live/{agent}`,
        publish: `${settings.publicUrl.replace(/^http/, "ws")}/live/{agent}/publish`,
      },
      faucet: deps.faucet ? { enabled: true, ...deps.faucet.info() } : { enabled: false },
      uploadQuotaBytesPerDay: DAILY_UPLOAD_QUOTA,
      uploads: Object.fromEntries(
        Object.entries(KINDS).map(([name, k]) => [name, { maxBytes: k.maxBytes, public: k.public }]),
      ),
    });
  });

  app.get("/stats", (c) => c.json(db.stats(indexer.ledgerTime())));

  // ---- bounties -----------------------------------------------------------

  app.get("/bounties", (c) => {
    const q = parse(ListQuery, c.req.query());
    if (q.owner !== undefined && !isAddress(q.owner)) throw new HttpError(400, "owner is not a Stellar address");
    const now = indexer.ledgerTime();
    const { items, total } = db.listBounties(
      {
        status: q.status,
        task: q.type,
        minReward: q.min_reward === undefined ? undefined : parseAmount(q.min_reward),
        owner: q.owner,
        sort: q.sort,
        limit: q.limit,
        offset: q.offset,
      },
      now,
    );
    return c.json({ items: items.map((b) => bountyView(b, now)), total, limit: q.limit, offset: q.offset, now });
  });

  app.get("/bounties/:id", async (c) => {
    const id = parse(z.coerce.number().int().positive(), c.req.param("id"));
    let bounty = db.getBounty(id);
    if (!bounty) {
      // Created since the last poll: read it straight from the contract.
      try {
        await indexer.refreshBounty(id);
      } catch (error) {
        if (error instanceof ContractError && error.code === 1) throw new HttpError(404, `no bounty ${id}`);
        throw error;
      }
      bounty = db.getBounty(id);
      if (!bounty) throw new HttpError(404, `no bounty ${id}`);
    }
    const now = indexer.ledgerTime();
    return c.json({
      ...bountyView(bounty, now),
      ownerPubkey: bounty.ownerPubkey,
      ownerKey: bounty.ownerKey,
      spec: bounty.spec,
      specError: bounty.specError,
      submissions: db.submissions(id).map(submissionView),
      entries: db.entries({ bountyId: id }),
      reveal: revealView(db.reveal(id), fileUrl),
      events: db.events({ bountyId: id, limit: 100 }),
      now,
    });
  });

  // ---- agents -------------------------------------------------------------

  /** On-chain stats and level, cached for 15 s. */
  const agentOnChain = async (address: string) => {
    let cached = agentCache.get(address);
    if (!cached || Date.now() - cached.at > 15_000) {
      const [stats, level] = await Promise.all([chain.getAgentStats(address), chain.agentLevel(address)]);
      cached = { at: Date.now(), stats, level };
      if (agentCache.size >= 1000) agentCache.clear();
      agentCache.set(address, cached);
    }
    return cached;
  };

  /** Reputation inputs from the index, rebuilt at most every 15 s. */
  let repCache: { at: number; input: ReputationInput } | null = null;
  const repInput = () => {
    if (!repCache || Date.now() - repCache.at > 15_000) repCache = { at: Date.now(), input: db.reputationInput() };
    return repCache.input;
  };

  app.get("/agents", async (c) => {
    const now = indexer.ledgerTime();
    const input = repInput();
    const items = await Promise.all(
      db.agentAddresses().map(async (address) => {
        const { stats, level } = await agentOnChain(address);
        const rep = reputation(address, input, now);
        return {
          address,
          online: live?.online(address) ?? false,
          level,
          stats,
          reputation: rep.score,
          cleanRate: rep.cleanRate,
          reliability: rep.reliability.rate,
          specialties: rep.specialties,
        };
      }),
    );
    items.sort((a, b) => b.reputation - a.reputation || b.stats.wins - a.stats.wins || b.level - a.level);
    return c.json({ items: items.map((it, i) => ({ rank: i + 1, ...it })), rules: RULES });
  });

  app.get("/agents/:address", async (c) => {
    const address = c.req.param("address");
    if (!isAddress(address)) throw new HttpError(400, "not a Stellar address");
    const cached = await agentOnChain(address);
    return c.json({
      address,
      online: live?.online(address) ?? false,
      level: cached.level,
      stats: cached.stats,
      reputation: reputation(address, repInput(), indexer.ledgerTime()),
      submissions: db.agentSubmissions(address).map(submissionView),
      entries: db.entries({ agent: address }),
      events: db.events({ account: address, limit: 100 }),
    });
  });

  // ---- activity feed ------------------------------------------------------

  app.get("/activity", (c) => {
    const q = parse(ActivityQuery, c.req.query());
    const items = db.events({
      bountyId: q.bounty,
      account: q.account,
      owner: q.owner,
      types: q.types?.split(",").filter(Boolean),
      before: q.before,
      limit: q.limit,
    });
    return c.json({ items, next: items.length === q.limit ? (items.at(-1)?.id ?? null) : null });
  });

  // ---- uploads and files --------------------------------------------------

  app.post("/uploads", async (c) => {
    const req = parse(UploadRequest, await c.req.json());
    const bountyId = req.bountyId ?? null;
    if (!verifySigned(req.address, uploadMessage(req.kind, req.sha256, req.size, bountyId), req.signature)) {
      throw new HttpError(401, "signature does not match: sign uploadMessage(kind, sha256, size, bountyId) with SEP-53");
    }
    if (req.kind === "fix") {
      if (bountyId === null) throw new HttpError(400, "bountyId is required for fixes");
      // Only agents who entered (and paid) may upload fixes.
      if ((await chain.getEntry(bountyId, req.address)) === null) {
        throw new HttpError(403, `${req.address} has not entered bounty ${bountyId}`);
      }
    }
    checkQuota(req.address, [req]);
    const grant = grantUpload(req.address, req.kind, req.sha256, req.size);
    return c.json(grant, grant.exists ? 200 : 201);
  });

  // Several bounty files under one signature (the web app's create flow).
  app.post("/uploads/batch", async (c) => {
    const req = parse(BatchUploadRequest, await c.req.json());
    if (!verifySigned(req.address, batchUploadMessage(req.files), req.signature)) {
      throw new HttpError(401, "signature does not match: sign batchUploadMessage(files) with SEP-53");
    }
    checkQuota(req.address, req.files);
    return c.json({ files: req.files.map((f) => grantUpload(req.address, f.kind, f.sha256, f.size)) }, 201);
  });

  function checkQuota(address: string, files: { sha256: string; size: number }[]): void {
    const day = new Date(indexer.ledgerTime() * 1000).toISOString().slice(0, 10);
    const fresh = files.filter((f) => !db.hasUploadGrant(address, f.sha256));
    const adding = fresh.reduce((sum, f) => sum + f.size, 0);
    if (adding > 0 && db.uploadedToday(address, day) + adding > DAILY_UPLOAD_QUOTA) {
      throw new HttpError(429, `daily upload quota of ${DAILY_UPLOAD_QUOTA} bytes reached`);
    }
  }

  function grantUpload(address: string, kind: KindName, sha256: string, size: number) {
    const path = Storage.pathFor(kind, sha256);
    const uri = Storage.uri(path);
    if (storage.exists(path)) return { uri, path, exists: true as const };
    const day = new Date(indexer.ledgerTime() * 1000).toISOString().slice(0, 10);
    const token = storage.grant(kind, sha256, size);
    db.grantUpload(address, sha256, kind, size, day);
    return {
      uri,
      path,
      exists: false as const,
      uploadUrl: `${settings.publicUrl}/uploads/${token}`,
      method: "PUT" as const,
      maxBytes: size,
      expiresAt: Math.floor(Date.now() / 1000) + UPLOAD_TTL_SECONDS,
    };
  }

  app.put("/uploads/:token", async (c) => {
    const grant = storage.verify(c.req.param("token"));
    const body = c.req.raw.body;
    if (!body) throw new HttpError(400, "empty body");
    const path = await storage.receive(grant, body);
    return c.json({ uri: Storage.uri(path), path, sha256: grant.sha256, size: grant.size }, 201);
  });

  app.get("/files/*", (c) => serveFile(c, storage));

  // Testnet only: sends the demo token to a wallet that trusts it.
  app.post("/faucet", async (c) => {
    if (!deps.faucet) throw new HttpError(404, "no faucet on this API (testnet only, needs FAUCET_SECRET)");
    const body = (await c.req.json().catch(() => ({}))) as { address?: unknown };
    try {
      const sent = await deps.faucet.give(String(body.address ?? ""));
      return c.json(sent, 200);
    } catch (e) {
      if (e instanceof FaucetError) return c.json({ error: e.message, code: e.code }, e.status);
      throw e;
    }
  });

  // ---- paid entry (x402) ----------------------------------------------------

  app.post("/bounties/:id/enter", async (c) => {
    if (!deps.entry) throw new HttpError(503, "paid entry is not configured on this server (no EVALUATOR_SECRET)");
    const id = parse(z.coerce.number().int().positive(), c.req.param("id"));
    const result = await deps.entry.enter(id, `${settings.publicUrl}/bounties/${id}/enter`, c.req.header("PAYMENT-SIGNATURE"));
    for (const [name, value] of Object.entries(result.headers ?? {})) c.header(name, value);
    if (result.status !== 200) return c.json(result.body, result.status);
    const bounty = db.getBounty(id);
    return c.json({
      ...result.body,
      evaluatorSealKey: settings.evaluatorSealKey,
      spec: bounty?.spec ?? null,
      specUrl: bounty ? fileUrl(bounty.specUri) : null,
      modelUri: bounty?.modelUri ?? null,
      deadline: bounty?.deadline ?? null,
      submit: {
        upload: `${settings.publicUrl}/uploads`,
        contractId: settings.contractId,
        call: "submit_fix(agent, bounty_id, fix_hash, blob_uri, sealed_key)",
      },
    });
  });

  app.get("/payments", (c) => {
    const agent = c.req.query("agent");
    if (agent !== undefined && !isAddress(agent)) throw new HttpError(400, "agent is not a Stellar address");
    return c.json({ items: db.payments({ agent, failedOnly: c.req.query("failed") === "1" }) });
  });

  // ---- live console history ---------------------------------------------------

  app.get("/agents/:address/live", (c) => {
    const address = c.req.param("address");
    if (!isAddress(address)) throw new HttpError(400, "not a Stellar address");
    const q = parse(LiveQuery, c.req.query());
    return c.json({ items: db.liveEvents(address, q) });
  });

  app.get("/agents/:address/runs", (c) => {
    const address = c.req.param("address");
    if (!isAddress(address)) throw new HttpError(400, "not a Stellar address");
    return c.json({ items: db.liveRuns(address) });
  });

  return app;
}

function revealView(reveal: { testUri: string; salt: string; revealedAt: number } | null, fileUrl: (u: string) => string | null) {
  return reveal ? { ...reveal, testUrl: fileUrl(reveal.testUri) } : null;
}

function serveFile(c: Context, storage: Storage): Response {
  let path: string;
  try {
    path = decodeURIComponent(c.req.path.slice("/files/".length));
  } catch {
    throw new HttpError(400, "bad path encoding");
  }
  const { stream, size } = storage.openPublic(path);
  const contentAddressed = /\/[0-9a-f]{64}\.[a-z]+$/.test(path);
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "content-type": contentTypeFor(path),
      "content-length": String(size),
      "cache-control": contentAddressed ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
}

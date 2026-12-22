/**
 * Live console relay (`WS /live/:agent`).
 *
 * An agent's runner connects to `/live/:agent/publish`, proves it holds the
 * agent's key by signing a one-time challenge, then streams structured
 * events (think / act / train / eval / chain / error). Viewers connect to
 * `/live/:agent` and get the recent history followed by new events. The
 * indexer adds the agent's on-chain events (entries, submissions, scores,
 * payouts) to the same stream, so the web console shows both.
 *
 * Every event is stored, which is the trainer's training history.
 */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { StrKey } from "@stellar/stellar-sdk";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { liveMessage, verifySigned } from "./auth.ts";
import type { ContractEvent } from "./chain.ts";
import type { Db, LiveRow } from "./db.ts";

export const EVENT_TYPES = ["think", "act", "train", "eval", "chain", "error", "status"] as const;
export const MAX_EVENT_BYTES = 4096;
const HISTORY_ON_CONNECT = 200;
const CHALLENGE_TTL_MS = 60_000;
/** Per publisher: a burst of 40, refilled at 20 events a second. */
const RATE_BURST = 40;
const RATE_PER_SECOND = 20;

const Primitive = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);

export const LiveEventSchema = z
  .object({
    type: z.enum(EVENT_TYPES),
    run: z.string().min(1).max(64).optional(),
    msg: z.string().max(2000).optional(),
  })
  // Extra fields: primitives or short arrays of numbers (loss sparklines).
  .catchall(z.union([Primitive, z.array(z.number()).max(512)]));

export type LiveEvent = z.infer<typeof LiveEventSchema>;

/** Anything that looks like a secret is replaced before an event is stored or sent. */
const SECRET_PATTERNS: RegExp[] = [
  /\bS[A-Z2-7]{55}\b/g, // Stellar secret seed
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI / Anthropic style keys
  /\bhf_[A-Za-z0-9]{20,}/g, // Hugging Face tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key ids
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub tokens
];

export function scrub(value: string): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match) =>
      pattern === SECRET_PATTERNS[0] && !StrKey.isValidEd25519SecretSeed(match) ? match : "[redacted]",
    );
  }
  return out;
}

function scrubEvent(event: LiveEvent): LiveEvent {
  return Object.fromEntries(
    Object.entries(event).map(([k, v]) => [k, typeof v === "string" ? scrub(v) : v]),
  ) as LiveEvent;
}

const TOKEN_DECIMALS = 7;

function tokens(units: unknown): string {
  const value = BigInt(String(units ?? 0));
  const whole = value / 10n ** BigInt(TOKEN_DECIMALS);
  const fraction = (value % 10n ** BigInt(TOKEN_DECIMALS)).toString().padStart(TOKEN_DECIMALS, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function percent(bps: unknown): string {
  return `${(Number(bps) / 100).toFixed(2)}%`;
}

/** Turns an agent's contract event into a console line; null for events that aren't about an agent. */
export function chainLine(e: ContractEvent): LiveEvent | null {
  const base = { type: "chain" as const, tx: e.txHash, bounty: e.bountyId, ledger: e.ledger };
  const d = e.data;
  switch (e.type) {
    case "entry_registered":
      return { ...base, msg: d.paid_on_chain ? `Entered bounty #${e.bountyId} (fee ${tokens(d.entry_fee)} paid on-chain)` : `Entered bounty #${e.bountyId} (fee ${tokens(d.entry_fee)} paid over x402)` };
    case "fix_submitted":
      return { ...base, msg: `Fix #${d.submission_id} submitted to bounty #${e.bountyId}`, fix_hash: String(d.fix_hash ?? "") };
    case "score_posted":
      return {
        ...base,
        msg: `Fix #${d.submission_id} scored ${percent(d.score)}, regression ${percent(d.regression)}${d.eligible ? ", eligible" : d.clean ? ", below target" : ", failed regression check"}`,
        score: Number(d.score),
        regression: Number(d.regression),
      };
    case "settled":
      return { ...base, msg: `Won bounty #${e.bountyId}: paid ${tokens(d.payout)}`, payout: String(d.payout) };
    default:
      return null;
  }
}

export interface Viewer {
  send(data: string): void;
}

interface Challenge {
  nonce: string;
  expires: number;
}

export class LiveHub {
  private readonly db: Db;
  private readonly viewers = new Map<string, Set<Viewer>>();
  /** Authenticated runner connections per agent. */
  private readonly publishers = new Map<string, number>();

  constructor(db: Db) {
    this.db = db;
  }

  // ---- viewers --------------------------------------------------------------

  watch(agent: string, viewer: Viewer): () => void {
    let set = this.viewers.get(agent);
    if (!set) this.viewers.set(agent, (set = new Set()));
    set.add(viewer);
    viewer.send(
      JSON.stringify({ type: "hello", agent, online: this.online(agent), history: this.db.liveEvents(agent, { limit: HISTORY_ON_CONNECT }) }),
    );
    return () => {
      set.delete(viewer);
      if (set.size === 0) this.viewers.delete(agent);
    };
  }

  viewerCount(agent: string): number {
    return this.viewers.get(agent)?.size ?? 0;
  }

  // ---- presence -------------------------------------------------------------

  /** True while the agent's runner is connected and authenticated. */
  online(agent: string): boolean {
    return (this.publishers.get(agent) ?? 0) > 0;
  }

  /** Records a runner connecting (true) or leaving (false) and tells the viewers. */
  presence(agent: string, connected: boolean): void {
    const before = this.online(agent);
    const count = Math.max(0, (this.publishers.get(agent) ?? 0) + (connected ? 1 : -1));
    if (count === 0) this.publishers.delete(agent);
    else this.publishers.set(agent, count);
    if (this.online(agent) === before) return;
    const message = JSON.stringify({ type: "presence", online: this.online(agent), at: Date.now() });
    for (const viewer of this.viewers.get(agent) ?? []) viewer.send(message);
  }

  // ---- publishing -----------------------------------------------------------

  challenge(): Challenge {
    return { nonce: randomBytes(24).toString("base64url"), expires: Date.now() + CHALLENGE_TTL_MS };
  }

  verify(agent: string, challenge: Challenge, signature: string): boolean {
    return Date.now() <= challenge.expires && verifySigned(agent, liveMessage(agent, challenge.nonce), signature);
  }

  /** Validates, scrubs, stores and broadcasts one event. Returns the stored row or an error. */
  publish(agent: string, raw: unknown): { row: LiveRow } | { error: string } {
    if (Buffer.byteLength(JSON.stringify(raw ?? null)) > MAX_EVENT_BYTES) {
      return { error: `event is larger than ${MAX_EVENT_BYTES} bytes` };
    }
    const parsed = LiveEventSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { error: issue ? `${issue.path.join(".") || "event"}: ${issue.message}` : "invalid event" };
    }
    return { row: this.store(agent, scrubEvent(parsed.data)) };
  }

  /** Adds the indexer's new contract events to the agents' streams. */
  publishChain(events: ContractEvent[]): void {
    for (const event of events) {
      if (!event.account) continue;
      const line = chainLine(event);
      if (line) this.store(event.account, line);
    }
  }

  private store(agent: string, event: LiveEvent): LiveRow {
    const at = Date.now();
    const { type, run, ...data } = event;
    const id = this.db.insertLive(agent, run ?? null, type, at, data);
    const row: LiveRow = { id, agent, run: run ?? null, type, at, data };
    const message = JSON.stringify({ type: "event", event: row });
    for (const viewer of this.viewers.get(agent) ?? []) viewer.send(message);
    return row;
  }
}

// ---------------------------------------------------------------------------
// WebSocket wiring
// ---------------------------------------------------------------------------

const LIVE_PATH = /^\/live\/(G[A-Z2-7]{55})(\/publish)?\/?$/;

class TokenBucket {
  private tokens = RATE_BURST;
  private last = Date.now();

  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(RATE_BURST, this.tokens + ((now - this.last) / 1000) * RATE_PER_SECOND);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

function send(socket: WebSocket, message: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

/** Handles WebSocket upgrades for /live/... on the API's HTTP server. */
export function attachLive(server: Server, hub: LiveHub, log: (message: string) => void = () => {}): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_EVENT_BYTES * 2 });
  const alive = new WeakSet<WebSocket>();

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // A client that drops the connection (ECONNRESET) must not crash the server.
    socket.on("error", () => socket.destroy());
    const match = LIVE_PATH.exec(new URL(req.url ?? "/", "http://localhost").pathname);
    const agent = match?.[1];
    if (!match || !agent || !StrKey.isValidEd25519PublicKey(agent)) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", (e) => log(`live socket error: ${e.message}`));
      alive.add(ws);
      ws.on("pong", () => alive.add(ws));
      if (match[2]) handlePublisher(ws, agent);
      else handleViewer(ws, agent);
    });
  });

  function handleViewer(ws: WebSocket, agent: string): void {
    const stop = hub.watch(agent, { send: (data) => ws.readyState === ws.OPEN && ws.send(data) });
    ws.on("close", stop);
    // Viewers only listen.
    ws.on("message", () => send(ws, { type: "error", error: "this stream is read-only; publish on /live/<agent>/publish" }));
  }

  function handlePublisher(ws: WebSocket, agent: string): void {
    const challenge = hub.challenge();
    const bucket = new TokenBucket();
    let authed = false;
    send(ws, { type: "challenge", nonce: challenge.nonce, message: liveMessage(agent, challenge.nonce) });
    const authTimer = setTimeout(() => !authed && ws.close(4401, "authentication timed out"), CHALLENGE_TTL_MS);

    ws.on("message", (data) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        send(ws, { type: "error", error: "messages must be JSON" });
        return;
      }
      if (!authed) {
        const signature = (message as { signature?: unknown })?.signature;
        if (typeof signature !== "string" || !hub.verify(agent, challenge, signature)) {
          ws.close(4401, "bad signature");
          return;
        }
        authed = true;
        clearTimeout(authTimer);
        hub.presence(agent, true);
        log(`live: ${agent.slice(0, 6)}… publishing`);
        send(ws, { type: "ready", viewers: hub.viewerCount(agent) });
        return;
      }
      if (!bucket.take()) {
        send(ws, { type: "error", error: "rate limit: event dropped" });
        return;
      }
      const result = hub.publish(agent, message);
      if ("error" in result) send(ws, { type: "error", error: result.error });
    });
    ws.on("close", () => {
      clearTimeout(authTimer);
      if (authed) hub.presence(agent, false);
    });
  }

  // Drop connections that stop answering pings.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, 30_000);

  return () => {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.close(1001, "server shutting down");
    wss.close();
  };
}

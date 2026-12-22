/**
 * File storage for bounty specs, public examples, adapters, sealed fixes and
 * test sets, kept under STORAGE_DIR and addressed as `patchwork://<path>`
 * (the evaluator reads the same directory).
 *
 * Uploads are content-addressed: the client says the sha256 and size first,
 * gets a short-lived signed upload URL, and the file lands at
 * `<kind dir>/<sha256>.<ext>` only if the bytes match. A URI therefore
 * commits to its content and can be put on-chain before anyone downloads it.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface Kind {
  dir: string;
  ext: string;
  maxBytes: number;
  contentType: string;
  /** Served by GET /files. Hidden test sets are not. */
  public: boolean;
}

const MB = 1024 * 1024;

export const KINDS = {
  spec: { dir: "specs", ext: "json", maxBytes: 1 * MB, contentType: "application/json", public: true },
  examples: { dir: "examples", ext: "jsonl", maxBytes: 20 * MB, contentType: "application/x-ndjson", public: true },
  adapter: { dir: "adapters", ext: "zip", maxBytes: 500 * MB, contentType: "application/zip", public: true },
  // Sealed blobs are encrypted, so they can be public; the evaluator still
  // reads them straight from disk.
  fix: { dir: "fixes", ext: "sealed", maxBytes: 210 * MB, contentType: "application/octet-stream", public: true },
  test_set: { dir: "test-sets", ext: "sealed", maxBytes: 50 * MB, contentType: "application/octet-stream", public: false },
  reveal: { dir: "reveals", ext: "jsonl", maxBytes: 50 * MB, contentType: "application/x-ndjson", public: true },
} as const satisfies Record<string, Kind>;

export type KindName = keyof typeof KINDS;

/**
 * Public files: the demo data, public kinds, and the evaluator's published
 * score reports (reports/<bounty>-<submission>.json: on-chain scores plus base
 * vs fixed answers on the public examples).
 */
export const PUBLIC_PREFIXES = ["demo/", "reports/", ...Object.values(KINDS).filter((k) => k.public).map((k) => `${k.dir}/`)];

export const UPLOAD_TTL_SECONDS = 15 * 60;

export class StorageError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413;
  constructor(status: 400 | 403 | 404 | 409 | 413, message: string) {
    super(message);
    this.name = "StorageError";
    this.status = status;
  }
}

export interface UploadGrant {
  kind: KindName;
  sha256: string;
  size: number;
  /** Unix seconds. */
  exp: number;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** Checks a storage path: relative, forward slashes, no `..`, no hidden parts. */
export function safePath(path: string): string {
  const normalized = posix.normalize(path);
  if (
    !path ||
    path.includes("\\") ||
    path.includes("\0") ||
    normalized !== path ||
    path.startsWith("/") ||
    path.split("/").some((part) => part === ".." || part === "." || part.startsWith("."))
  ) {
    throw new StorageError(400, `invalid storage path: ${path}`);
  }
  return path;
}

export class Storage {
  readonly root: string;
  private readonly secret: Buffer;

  constructor(root: string, secret: Buffer) {
    this.root = root;
    this.secret = secret;
    mkdirSync(root, { recursive: true });
  }

  static pathFor(kind: KindName, sha256: string): string {
    const k = KINDS[kind];
    return `${k.dir}/${sha256}.${k.ext}`;
  }

  static uri(path: string): string {
    return `patchwork://${path}`;
  }

  /** The storage path in a `patchwork://` URI, or null for other schemes. */
  static pathOf(uri: string): string | null {
    return uri.startsWith("patchwork://") ? safePath(uri.slice("patchwork://".length)) : null;
  }

  file(path: string): string {
    return join(this.root, ...safePath(path).split("/"));
  }

  exists(path: string): boolean {
    return existsSync(this.file(path));
  }

  // ---- upload grants ------------------------------------------------------

  grant(kind: KindName, sha256: string, size: number, now = Math.floor(Date.now() / 1000)): string {
    const k = KINDS[kind];
    if (!SHA256.test(sha256)) throw new StorageError(400, "sha256 must be 64 lowercase hex characters");
    if (!Number.isSafeInteger(size) || size <= 0) throw new StorageError(400, "size must be a positive integer");
    if (size > k.maxBytes) throw new StorageError(413, `${kind} files are limited to ${k.maxBytes} bytes`);
    const payload = Buffer.from(JSON.stringify({ kind, sha256, size, exp: now + UPLOAD_TTL_SECONDS } satisfies UploadGrant))
      .toString("base64url");
    return `${payload}.${this.sign(payload)}`;
  }

  verify(token: string, now = Math.floor(Date.now() / 1000)): UploadGrant {
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra !== undefined) throw new StorageError(403, "malformed upload token");
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new StorageError(403, "bad upload token signature");
    }
    const grant = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as UploadGrant;
    if (!(grant.kind in KINDS)) throw new StorageError(403, "unknown upload kind");
    if (grant.exp < now) throw new StorageError(403, "upload token expired");
    return grant;
  }

  private sign(payload: string): string {
    return createHmac("sha256", this.secret).update(payload).digest("base64url");
  }

  /**
   * Streams an upload to disk, checking size and sha256 as it goes. The file
   * only appears at its final path once it matches the grant.
   */
  async receive(grant: UploadGrant, body: AsyncIterable<Uint8Array>): Promise<string> {
    const path = Storage.pathFor(grant.kind, grant.sha256);
    const target = this.file(path);
    if (existsSync(target)) return path;
    mkdirSync(join(this.root, ".tmp"), { recursive: true });
    const tmp = join(this.root, ".tmp", `${grant.sha256}-${randomBytes(6).toString("hex")}`);
    const hash = createHash("sha256");
    let size = 0;
    async function* checked() {
      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > grant.size) throw new StorageError(413, `upload is larger than the declared ${grant.size} bytes`);
        hash.update(chunk);
        yield chunk;
      }
    }
    try {
      // pipeline settles only after the file is closed, so the cleanup below
      // never races an open handle.
      await pipeline(Readable.from(checked()), createWriteStream(tmp));
      if (size !== grant.size) throw new StorageError(400, `expected ${grant.size} bytes, got ${size}`);
      const digest = hash.digest("hex");
      if (digest !== grant.sha256) throw new StorageError(409, `sha256 mismatch: got ${digest}`);
      mkdirSync(join(target, ".."), { recursive: true });
      renameSync(tmp, target);
      return path;
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  // ---- reads ----------------------------------------------------------------

  /** Opens a public file for download. Private kinds (hidden test sets) are refused. */
  openPublic(path: string): { stream: Readable; size: number } {
    safePath(path);
    if (!PUBLIC_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      throw new StorageError(404, "not found");
    }
    const file = this.file(path);
    if (!existsSync(file) || !statSync(file).isFile()) throw new StorageError(404, "not found");
    return { stream: createReadStream(file), size: statSync(file).size };
  }

  async readText(path: string, maxBytes: number): Promise<string> {
    const file = this.file(path);
    if (!existsSync(file)) throw new StorageError(404, `${path} is not in storage`);
    if (statSync(file).size > maxBytes) throw new StorageError(413, `${path} is larger than ${maxBytes} bytes`);
    return readFile(file, "utf8");
  }
}

export function contentTypeFor(path: string): string {
  for (const kind of Object.values(KINDS)) {
    if (path.endsWith(`.${kind.ext}`)) return kind.contentType;
  }
  return "application/octet-stream";
}

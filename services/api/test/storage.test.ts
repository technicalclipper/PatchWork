import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { safePath, Storage, StorageError, UPLOAD_TTL_SECONDS } from "../src/storage.ts";
import { tempDir } from "./fakes.ts";

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function* chunks(data: Uint8Array, size = 7): AsyncIterable<Uint8Array> {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

function rejectsWith(status: number, pattern: RegExp) {
  return (error: unknown) => error instanceof StorageError && error.status === status && pattern.test(error.message);
}

describe("storage paths", () => {
  test("accepts plain relative paths", () => {
    assert.equal(safePath("fixes/abc.sealed"), "fixes/abc.sealed");
  });

  for (const bad of ["", "../x", "a/../../x", "/etc/passwd", "a\\b", "a//b", "./a", "a/.hidden", "a\0b", ".tmp/x"]) {
    test(`rejects ${JSON.stringify(bad)}`, () => {
      assert.throws(() => safePath(bad), StorageError);
    });
  }

  test("patchwork URIs map to storage paths; other schemes do not", () => {
    assert.equal(Storage.pathOf("patchwork://specs/a.json"), "specs/a.json");
    assert.equal(Storage.pathOf("https://example.com/a.json"), null);
    assert.throws(() => Storage.pathOf("patchwork://../secret"), StorageError);
  });
});

describe("upload grants", () => {
  const storage = new Storage(tempDir(), randomBytes(32));
  const hash = "a".repeat(64);

  test("round-trip", () => {
    const grant = storage.verify(storage.grant("fix", hash, 10));
    assert.equal(grant.kind, "fix");
    assert.equal(grant.sha256, hash);
    assert.equal(grant.size, 10);
  });

  test("tampered payload is refused", () => {
    const [, sig] = storage.grant("spec", hash, 10).split(".");
    const forged = Buffer.from(JSON.stringify({ kind: "spec", sha256: hash, size: 10 ** 9, exp: 9e9 })).toString("base64url");
    assert.throws(() => storage.verify(`${forged}.${sig}`), rejectsWith(403, /signature/));
  });

  test("token from another server secret is refused", () => {
    const other = new Storage(tempDir(), randomBytes(32));
    assert.throws(() => storage.verify(other.grant("spec", hash, 10)), rejectsWith(403, /signature/));
  });

  test("expired token is refused", () => {
    const token = storage.grant("spec", hash, 10, 1000);
    assert.throws(() => storage.verify(token, 1000 + UPLOAD_TTL_SECONDS + 1), rejectsWith(403, /expired/));
  });

  test("size limits per kind", () => {
    assert.throws(() => storage.grant("spec", hash, 2 * 1024 * 1024), rejectsWith(413, /limited/));
    assert.throws(() => storage.grant("spec", hash, 0), rejectsWith(400, /positive/));
    assert.throws(() => storage.grant("spec", "XYZ", 5), rejectsWith(400, /sha256/));
  });
});

describe("receiving uploads", () => {
  test("stores the file at its content address", async () => {
    const root = tempDir();
    const storage = new Storage(root, randomBytes(32));
    const data = randomBytes(1000);
    const grant = storage.verify(storage.grant("fix", sha(data), data.length));
    const path = await storage.receive(grant, chunks(data));
    assert.equal(path, `fixes/${sha(data)}.sealed`);
    assert.ok(existsSync(join(root, "fixes", `${sha(data)}.sealed`)));
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
  });

  test("wrong bytes never reach the final path", async () => {
    const root = tempDir();
    const storage = new Storage(root, randomBytes(32));
    const data = randomBytes(100);
    const grant = storage.verify(storage.grant("fix", sha(data), data.length));
    await assert.rejects(storage.receive(grant, chunks(randomBytes(100))), rejectsWith(409, /sha256 mismatch/));
    await assert.rejects(storage.receive(grant, chunks(randomBytes(101))), rejectsWith(413, /larger/));
    await assert.rejects(storage.receive(grant, chunks(data.subarray(0, 99))), rejectsWith(400, /expected 100/));
    assert.equal(storage.exists(`fixes/${sha(data)}.sealed`), false);
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
  });
});

describe("public downloads", () => {
  const root = tempDir();
  const storage = new Storage(root, randomBytes(32));
  mkdirSync(join(root, "test-sets"), { recursive: true });
  mkdirSync(join(root, "specs"), { recursive: true });
  writeFileSync(join(root, "test-sets", "hidden.sealed"), "secret");
  writeFileSync(join(root, "specs", "a.json"), "{}");

  test("public kinds are served", () => {
    const { size, stream } = storage.openPublic("specs/a.json");
    stream.destroy();
    assert.equal(size, 2);
  });

  test("hidden test sets are not", () => {
    assert.throws(() => storage.openPublic("test-sets/hidden.sealed"), rejectsWith(404, /not found/));
  });

  test("traversal is refused", () => {
    assert.throws(() => storage.openPublic("specs/../test-sets/hidden.sealed"), StorageError);
  });
});

/**
 * The browser's sealing must match packages/patchwork-seal byte for byte.
 * These tests run the Python side from the repo's uv environment; they are
 * skipped when it is not set up.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { fromHex, generateOwnerKey, openFix, OpenFixError, ownerPublicKey, sealTestSet, testCommitment, toHex } from "../src/lib/seal.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PYTHON = [resolve(ROOT, ".venv/Scripts/python.exe"), resolve(ROOT, ".venv/bin/python")].find(existsSync);

function python(code: string, input = ""): string {
  return execFileSync(PYTHON!, ["-c", code], { input, cwd: ROOT, encoding: "utf8" });
}

describe("seal", { skip: PYTHON ? false : "no uv environment (.venv)" }, () => {
  test("opens a fix Python sealed to the evaluator and re-sealed to the owner", async () => {
    const owner = await generateOwnerKey();
    assert.equal(await ownerPublicKey(owner.secretKey), owner.publicKey);
    // What the agent and evaluator do: seal an adapter, then re-seal its key to the owner.
    const out = JSON.parse(
      python(
        `
import json, sys, tempfile, pathlib
from patchwork_seal.crypto import generate_keypair, open_key, seal_key
from patchwork_seal import seal_adapter
owner_pub = bytes.fromhex(sys.stdin.read().strip())
ev_sk, ev_pk = generate_keypair()
d = pathlib.Path(tempfile.mkdtemp())
(d / "adapter_config.json").write_text('{"r": 16}')
(d / "adapter_model.safetensors").write_bytes(b"weights" * 100)
fix = seal_adapter(d, ev_pk)
owner_key = seal_key(open_key(fix.sealed_key, ev_sk), owner_pub)
print(json.dumps({"blob": fix.blob.hex(), "owner_key": owner_key.hex(), "fix_hash": fix.fix_hash}))
`,
        owner.publicKey,
      ),
    ) as { blob: string; owner_key: string; fix_hash: string };

    const archive = await openFix(fromHex(out.blob), out.owner_key, owner.secretKey, out.fix_hash);
    assert.equal(toHex(archive.subarray(0, 2)), "504b", "a zip archive");

    const other = await generateOwnerKey();
    await assert.rejects(openFix(fromHex(out.blob), out.owner_key, other.secretKey, out.fix_hash), OpenFixError);
    await assert.rejects(openFix(fromHex(out.blob), out.owner_key, owner.secretKey, "00".repeat(32)), /mismatch/);
  });

  test("the evaluator opens a test set the browser sealed, and the commitment matches", async () => {
    const evaluator = await generateOwnerKey(); // any X25519 pair
    const test = new TextEncoder().encode('{"id": "h1", "text": "area man", "label": "sarcastic"}\n');
    const salt = fromHex("ab".repeat(32));
    const sealed = await sealTestSet(test, salt, evaluator.publicKey);
    const commitment = await testCommitment(test, salt);
    const out = python(
      `
import sys, json, hashlib
from nacl.public import PrivateKey, SealedBox
from patchwork_eval.data import commitment
d = json.loads(sys.stdin.read())
payload = SealedBox(PrivateKey(bytes.fromhex(d["sk"]))).decrypt(bytes.fromhex(d["sealed"]))
salt, test = payload[:32], payload[32:]
print(json.dumps({"salt": salt.hex(), "commitment": commitment(test, salt), "test": test.decode()}))
`,
      JSON.stringify({ sk: evaluator.secretKey, sealed: toHex(sealed) }),
    );
    const got = JSON.parse(out) as { salt: string; commitment: string; test: string };
    assert.equal(got.salt, "ab".repeat(32));
    assert.equal(got.commitment, commitment);
    assert.equal(got.test, new TextDecoder().decode(test));
  });
});

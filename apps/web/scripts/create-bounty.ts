/**
 * Creates a bounty through the same code the web wizard runs (lib/create.ts,
 * lib/browser.ts), with a local keypair standing in for the wallet. Used to
 * check the web flow on testnet without a browser extension.
 *
 *   node apps/web/scripts/create-bounty.ts [--owner pw-owner | --fresh] [--minutes 60] [--reward 10]
 *
 * --fresh makes a new account and funds it the way the wizard does:
 * Friendbot, a trustline, then the API's faucet. The owner key is written to
 * .data/web-e2e/bounty-<id>-owner.key.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import {
  accountState,
  addTrustline,
  createBounty,
  friendbot,
  getLedgerTime,
  getPublicConfig,
  requestFaucet,
  uploadFiles,
  type SignTransaction,
} from "../src/lib/browser.ts";
import { prepareBounty, toUnits } from "../src/lib/create.ts";
import { parseJsonl, taskType } from "../src/lib/tasks.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const { values: args } = parseArgs({
  options: {
    owner: { type: "string", default: "pw-owner" },
    fresh: { type: "boolean", default: false },
    minutes: { type: "string", default: "60" },
    reward: { type: "string", default: "10" },
    fee: { type: "string", default: "0.1" },
  },
});

const step = (msg: string) => console.log(`\n▸ ${msg}`);

function keypair(): Keypair {
  if (args.fresh) return Keypair.random();
  const secret = execFileSync("stellar", ["keys", "secret", args.owner!], { encoding: "utf8", windowsHide: true }).trim();
  return Keypair.fromSecret(secret);
}

const owner = keypair();
const address = owner.publicKey();
const config = await getPublicConfig();

/** What a wallet does: sign the XDR with the account's key. */
const signTransaction: SignTransaction = async (xdr, opts) => {
  const tx = TransactionBuilder.fromXDR(xdr, opts?.networkPassphrase ?? config.networkPassphrase);
  tx.sign(owner);
  return { signedTxXdr: tx.toXDR(), signerAddress: address };
};
const signMessage = async (message: string) => Buffer.from(owner.signMessage(message)).toString("base64");

console.log(`owner ${address}${args.fresh ? " (new account)" : ""}`);

if (args.fresh) {
  step("Friendbot");
  await friendbot(address);
  step("Trustline");
  console.log(`tx ${await addTrustline(config, address, signTransaction)}`);
  step("Faucet");
  const got = await requestFaucet(address);
  console.log(`${got.amount} received, tx ${got.tx}`);
}
const state = await accountState(config, address);
console.log(`balance ${state.tokenUnits} units`);

const read = (p: string) => new Uint8Array(readFileSync(resolve(ROOT, p)));
const task = taskType("sarcasm")!;
const hidden = read("demo/bounty/hidden/test.jsonl");
const hiddenRows = parseJsonl(new TextDecoder().decode(hidden), task);
if (hiddenRows.errors.length) throw new Error(hiddenRows.errors.join("\n"));

step("Seal the hidden test set and write the spec");
const prepared = await prepareBounty(
  {
    title: "Teach Qwen to recognise sarcastic headlines (web flow)",
    task,
    model: "Qwen/Qwen2.5-0.5B-Instruct",
    failure: "The model calls almost every headline sarcastic, so it only gets the sarcastic half right.",
    publicExamples: read("demo/bounty/public_examples.jsonl"),
    trainPool: read("demo/bounty/train_pool.jsonl"),
    hiddenTest: hidden,
    hiddenCount: hiddenRows.rows.length,
    targetBps: 8000,
    maxRegressionBps: 200,
    reward: toUnits(args.reward!)!,
    entryFee: toUnits(args.fee!)!,
    durationSeconds: Number(args.minutes) * 60,
    minLevel: 0,
  },
  config.evaluatorSealKey,
);
console.log(`test hash ${prepared.testHash}\nspec ${prepared.specUri}`);

step("Upload (one signature)");
const uris = await uploadFiles(address, prepared.files, signMessage, (d, t) => console.log(`  ${d}/${t}`));
if (uris[3] !== prepared.specUri) throw new Error(`spec stored at ${uris[3]}, expected ${prepared.specUri}`);

step("create_bounty");
const now = await getLedgerTime();
const created = await createBounty(
  config,
  address,
  {
    reward: toUnits(args.reward!)!,
    entryFee: toUnits(args.fee!)!,
    targetScore: 8000,
    maxRegression: 200,
    testHash: prepared.testHash,
    modelUri: "hf://Qwen/Qwen2.5-0.5B-Instruct",
    specUri: prepared.specUri,
    minLevel: 0,
    deadline: BigInt(now + Number(args.minutes) * 60),
    ownerPubkey: prepared.ownerKey.publicKey,
  },
  signTransaction,
);
console.log(`bounty #${created.id}, tx ${created.tx}`);

const dir = resolve(ROOT, ".data/web-e2e");
mkdirSync(dir, { recursive: true });
const keyPath = resolve(dir, `bounty-${created.id}-owner.key`);
writeFileSync(keyPath, `${prepared.ownerKey.secretKey}\n`);
console.log(`owner key ${keyPath}`);

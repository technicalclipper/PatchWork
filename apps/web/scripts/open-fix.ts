/**
 * Opens a delivered fix with the same code the Delivered fixes page runs.
 *
 *   node apps/web/scripts/open-fix.ts <bountyId> <owner key file> [out.zip]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { getBountyDetail } from "../src/lib/browser.ts";
import { openFix, ownerPublicKey } from "../src/lib/seal.ts";
import { listZip } from "../src/lib/zip.ts";
import { parseKeyText } from "../src/lib/owner-keys.ts";

const [id, keyFile, out] = process.argv.slice(2);
if (!id || !keyFile) throw new Error("usage: open-fix.ts <bountyId> <owner key file> [out.zip]");
const bounty = await getBountyDetail(Number(id));
const winner = bounty.submissions.find((s) => s.id === bounty.winner);
if (bounty.status !== "settled" || !winner?.blobUrl || !bounty.ownerKey) throw new Error(`bounty ${id} has no delivered fix`);
const secret = parseKeyText(readFileSync(keyFile, "utf8"));
if (!secret) throw new Error("not a key file");
console.log(`owner key matches on-chain: ${(await ownerPublicKey(secret)) === bounty.ownerPubkey}`);
const blob = new Uint8Array(await (await fetch(winner.blobUrl)).arrayBuffer());
const archive = await openFix(blob, bounty.ownerKey, secret, winner.fixHash);
console.log(`decrypted ${archive.length} bytes; sha256 matches fix hash ${winner.fixHash.slice(0, 12)}…`);
for (const f of listZip(archive)) console.log(`  ${f.name}  ${f.size}`);
if (out) writeFileSync(out, archive);

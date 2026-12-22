"use client";

import { useEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/client";
import { Button, formatBytes, Notice, TextArea } from "@/components/form";
import { useApp } from "@/components/providers";
import { downloadBytes, findOwnerKey, parseKeyText, saveOwnerKey } from "@/lib/owner-keys";
import { openFix, OpenFixError, ownerPublicKey } from "@/lib/seal";
import { listZip, readZipFile, type ZipEntry } from "@/lib/zip";

type State =
  | { at: "need-key" }
  | { at: "ready"; secret: string; source: "browser" | "file" }
  | { at: "opening"; secret: string }
  | { at: "open"; archive: Uint8Array; files: ZipEntry[] }
  | { at: "error"; message: string; secret?: string };

export function FixOpener({
  bountyId,
  owner,
  ownerPubkey,
  sealedKey,
  blobUrl,
  fixHash,
  model,
}: {
  bountyId: number;
  owner: string;
  ownerPubkey: string;
  sealedKey: string;
  blobUrl: string | null;
  fixHash: string;
  model: string;
}) {
  const { wallet } = useApp();
  const [state, setState] = useState<State>({ at: "need-key" });
  const [paste, setPaste] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const stored = findOwnerKey(ownerPubkey);
    if (stored) setState({ at: "ready", secret: stored.secretKey, source: "browser" });
  }, [ownerPubkey]);

  const loadKey = async (text: string) => {
    const secret = parseKeyText(text);
    if (!secret) return setState({ at: "error", message: "A key file holds 64 hex characters." });
    if ((await ownerPublicKey(secret)) !== ownerPubkey.toLowerCase()) {
      return setState({ at: "error", message: "That is not this bounty's owner key: its public key doesn't match the one on-chain." });
    }
    saveOwnerKey({ publicKey: ownerPubkey.toLowerCase(), secretKey: secret }, bountyId);
    setState({ at: "ready", secret, source: "file" });
  };

  const open = async (secret: string) => {
    if (!blobUrl) return setState({ at: "error", message: "The API has no copy of the fix blob.", secret });
    setState({ at: "opening", secret });
    try {
      const res = await fetch(blobUrl);
      if (!res.ok) throw new OpenFixError(`could not download the fix (${res.status})`);
      const archive = await openFix(new Uint8Array(await res.arrayBuffer()), sealedKey, secret, fixHash);
      setState({ at: "open", archive, files: listZip(archive) });
    } catch (e) {
      setState({ at: "error", message: e instanceof Error ? e.message : String(e), secret });
    }
  };

  const fileName = `patchwork-bounty-${bountyId}-fix.zip`;
  const patch = state.at === "open" ? readPatch(state.archive) : null;
  const patchSnippet = `# The fix is a config patch: patch.json in ${fileName}
import json
from transformers import AutoModelForCausalLM, AutoTokenizer

patch = json.load(open("patch.json"))
model = AutoModelForCausalLM.from_pretrained("${model}")
tokenizer = AutoTokenizer.from_pretrained("${model}")

def with_patch(question, ask, answer_of):
    """question: one example. ask(example) -> your usual chat messages for it.
    answer_of(example) -> its answer word. Returns the patched messages."""
    out = [{"role": "system", "content": patch["system_prompt"]}] if patch.get("system_prompt") else []
    for example in patch.get("few_shot", []):     # worked examples, in your task's own row format
        out += ask(example) + [{"role": "assistant", "content": answer_of(example)}]
    return out + ask(question)
`;
  const snippet = patch ? patchSnippet : `# pip install transformers peft
# unzip ${fileName} -d fix
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import PeftModel

base = AutoModelForCausalLM.from_pretrained("${model}")
tokenizer = AutoTokenizer.from_pretrained("${model}")
model = PeftModel.from_pretrained(base, "fix")   # the unzipped adapter
model = model.merge_and_unload()                 # optional: bake the fix in
`;

  return (
    <>
      <section className="card p-6">
        <h2 className="font-medium">Open the winning fix</h2>
        <p className="mt-1 text-sm text-muted">
          The fix&apos;s key was sealed to your owner key at settlement. Decryption happens in this browser; the key never leaves it.
        </p>
        {wallet.address && wallet.address !== owner && (
          <div className="mt-4">
            <Notice tone="warn">The connected wallet didn&apos;t post this bounty. Only the owner&apos;s key file can open the fix.</Notice>
          </div>
        )}

        <div className="mt-5">
          {state.at === "open" ? (
            <div className="flex flex-col gap-4">
              <Notice tone="ok" title="Decrypted and verified">
                sha256 of the archive matches the fix hash on-chain, so this is exactly the fix that was scored.
              </Notice>
              <ul className="divide-y divide-line rounded-md border border-line text-sm">
                {state.files.map((f) => (
                  <li key={f.name} className="flex justify-between gap-4 px-4 py-2">
                    <span className="num truncate">{f.name}</span>
                    <span className="num shrink-0 text-muted">{formatBytes(f.size)}</span>
                  </li>
                ))}
              </ul>
              <div>
                <Button onClick={() => downloadBytes(state.archive, fileName, "application/zip")}>
                  Download {patch ? "config patch" : "adapter"} ({formatBytes(state.archive.length)})
                </Button>
              </div>
              {patch && (
                <div className="rounded-md border border-line text-sm">
                  <div className="border-b border-line px-4 py-2 text-xs font-medium text-muted">System prompt</div>
                  <p className="px-4 py-3 whitespace-pre-wrap text-fg-2">{patch.system_prompt ?? "None: the model's default."}</p>
                  <div className="border-t border-line px-4 py-2 text-xs text-muted">
                    {patch.few_shot?.length ? `Plus ${patch.few_shot.length} worked examples placed before each question.` : "No worked examples."}
                  </div>
                </div>
              )}
            </div>
          ) : state.at === "ready" || state.at === "opening" || (state.at === "error" && state.secret) ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-fg-2">
                {state.at === "ready" && state.source === "browser" ? "Your owner key for this bounty is saved in this browser." : "Owner key loaded."}
              </p>
              <div>
                <Button onClick={() => void open((state as { secret: string }).secret)} disabled={state.at === "opening"}>
                  {state.at === "opening" ? "Decrypting…" : "Decrypt the fix"}
                </Button>
              </div>
              {state.at === "error" && <Notice tone="bad">{state.message}</Notice>}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-fg-2">This browser doesn&apos;t have the owner key. Load the key file you saved when you created the bounty.</p>
              <div className="flex flex-wrap gap-2">
                <input
                  ref={fileInput}
                  type="file"
                  accept=".key,.txt,text/plain"
                  className="sr-only"
                  aria-label="Owner key file"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) await loadKey(await f.text());
                  }}
                />
                <Button variant="secondary" onClick={() => fileInput.current?.click()}>
                  Load key file
                </Button>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted hover:text-fg">Or paste the key</summary>
                <div className="mt-2 flex flex-col gap-2">
                  <TextArea value={paste} onChange={(e) => setPaste(e.target.value)} rows={2} className="num" placeholder="64 hex characters" />
                  <div>
                    <Button variant="secondary" onClick={() => void loadKey(paste)} disabled={!paste.trim()}>
                      Use this key
                    </Button>
                  </div>
                </div>
              </details>
              {state.at === "error" && <Notice tone="bad">{state.message}</Notice>}
            </div>
          )}
        </div>
      </section>

      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-sm font-medium">How to load it</h2>
          <CopyButton value={snippet} label="Copy code" />
        </div>
        <pre className="num overflow-x-auto bg-surface-2 px-5 py-4 text-xs leading-relaxed text-fg-2">{snippet}</pre>
        <p className="border-t border-line px-5 py-3 text-xs text-muted">
          {patch ? (
            <>
              A config patch for <span className="num">{model}</span>: no weights change. Use its system prompt and worked examples
              around every prompt for this task.
            </>
          ) : (
            <>
              A LoRA adapter for <span className="num">{model}</span>. Load it on top of the base model with PEFT, or merge it in to serve one
              model.
            </>
          )}
        </p>
      </section>
    </>
  );
}

interface PatchJson {
  system_prompt?: string;
  few_shot?: unknown[];
}

/** The config patch inside a fix archive, or null for an adapter. */
function readPatch(archive: Uint8Array): PatchJson | null {
  const bytes = readZipFile(archive, "patch.json");
  if (!bytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as PatchJson;
  } catch {
    return null;
  }
}

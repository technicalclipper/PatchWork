# Evaluator

The neutral party that opens sealed fixes, scores them on the hidden test set and settles bounties on-chain. For the MVP it is trusted: see "What's trusted" in the [main README](../../README.md).

## What it does

| Step | When | On-chain call |
|---|---|---|
| Register a bounty | The owner hands over the hidden test set and salt (`register`), or the bounty's spec points to a sealed test set (found by itself, see below) | none. It checks `sha256(test set ‖ salt)` against the bounty's `test_hash` and refuses a mismatch |
| Score | Any time a fix is unscored, before or after the deadline | `post_score(bounty, submission, score, regression)` |
| Settle | After the deadline, once every fix is scored | `settle(bounty, owner_key)`: the winner's fix key re-sealed to the owner's X25519 key; no key when nothing is eligible, which refunds the owner |
| Reveal | After settlement | `reveal(evaluator, bounty, test_uri, salt)` so anyone can re-check the commitment and re-run scoring |

Bounties created in the web app register themselves. The owner's browser seals `salt (32 bytes) ‖ test set` to the evaluator's X25519 key and uploads it as a private `test_set` file; the spec says where, as `"hidden_test": {"sealed": "patchwork://test-sets/<sha256>.sealed"}`. Each `run` tick looks at new open bounties: it opens the sealed file, checks the task and model against the chain and the test set against the commitment, then registers the bounty with a local copy of the spec and test set. At reveal it publishes the test set to `reveals/<sha256>.jsonl` in storage, which the API serves, so anyone can check it. A bounty that fails a check is logged and not retried.

Scoring a fix:

1. Fetch the sealed blob (`patchwork://` storage, `file://` or `https://`).
2. Open the fix key with the evaluator's X25519 secret, decrypt the archive and check it against the on-chain `fix_hash`. This happens before the model loads, so a bad fix costs no GPU time.
3. Unpack it. A fix is either a LoRA adapter (`adapter_config.json` and `adapter_model.safetensors`) or a config patch (`patch.json`), plus an optional README: no pickles and no code. It must be a kind the bounty's spec accepts (`deliverable`: `lora_adapter`, `config_patch` or `any`).
4. A LoRA adapter is attached to the base model, scored on the hidden test set and the MMLU regression set, then detached. A config patch is checked against the bounty's task, then scored on the unchanged base model with its prompts: the system prompt applies to the regression set too, so a prompt that breaks other skills fails like a bad adapter would; worked examples apply only to the bounty's task.
5. Regression = base MMLU score − patched MMLU score, in basis points. The contract decides `clean` and `eligible` from the bounty's own limits.

A fix that can't be opened, doesn't match its hash or doesn't load is posted as score 0 with regression 100%, so it is never eligible and the bounty can still settle. A problem with the owner's setup (wrong model) is never posted against an agent.

Per-fix reports are saved in `.data/evaluator/reports/<bounty>-<submission>.json`.

After posting a score, the evaluator also publishes a public report to `reports/<bounty>-<submission>.json` in the API's storage, which the bounty page reads. It holds only what is on-chain or public already: the scores and regression, the totals, and the base model's and the fixed model's answers on the bounty's **public** examples (never the hidden test set). `publish-report` adds these answers to fixes scored before reports had them: it re-scores the fix, refuses if the score differs from the on-chain one, and posts nothing.

## Commands

```bash
uv run patchwork-evaluator keygen                 # once: X25519 key pair, secret into .env
uv run patchwork-evaluator pubkey                 # what agents seal fix keys to
uv run patchwork-evaluator register 3 --spec demo/bounty/spec.json \
    --hidden demo/bounty/hidden/test.jsonl --salt <hex> [--test-uri <url>]
uv run patchwork-evaluator status 3
uv run patchwork-evaluator score 3                # score unscored fixes, post scores
uv run patchwork-evaluator settle 3
uv run patchwork-evaluator reveal 3
uv run patchwork-evaluator run                    # all of the above, every 15 s
uv run patchwork-evaluator publish-report 3       # public before/after report for already-scored fixes
uv run patchwork-evaluator score-fix ...          # score one sealed fix offline
uv run patchwork-evaluator audit 10 [--owner-key FILE] [--no-rescore] [--json]
```

### Audit

`audit` lets anyone check a finished bounty. It needs no keys or funded account: it reads the contract by simulation and downloads the published files (repo paths in the demo specs come from GitHub, `patchwork://` URIs from the API's `/files`). It checks that:

1. the bounty is settled or refunded and its test set and salt are revealed
2. sha256(test set ‖ salt) equals the `test_hash` committed when the bounty was created
3. the test set has the size the spec announced, every example is valid, and none appears in the public examples or training pool
4. the paid fix is the one the contract's rule picks from the posted scores (highest eligible score, earlier fix on a tie), and its key went to the owner
5. the base model scores what the spec said on the revealed test set
6. with `--owner-key`: the winning fix opens, matches its on-chain hash, and re-scoring it gives the on-chain score and regression exactly

Scoring is deterministic, so step 6 must match to the basis point. On bounty #10 it re-scored 90.00% with regression −0.50%, the same as on-chain. Exits 1 if any check fails.

Transactions whose fee is too large for a transaction's 32-bit fee field (storage rent on a busy network can pass 429 XLM) are sent as fee bumps, as the Stellar CLI does. It signs with `EVALUATOR_SECRET` (a raw `S…` key or a Stellar CLI identity name such as `pw-evaluator`), which must be the contract's configured evaluator.

## Code

| File | Purpose |
|---|---|
| `chain.py` | Soroban client: reads by simulation, writes signed and polled; contract errors by name |
| `registry.py` | Bounties held, with the commitment check |
| `scoring.py` | Opening fixes and scoring adapters on the base model |
| `service.py` | Score, settle, reveal and the `run` loop |
| `storage.py` | Fetching blobs by URI |
| `audit.py` | The audit checks |
| `cli.py` | The commands above |

Tests: `uv run pytest services/evaluator/tests`. The service tests run the score → settle → reveal rules against a fake contract, including the owner opening the winning fix.

# patchwork-agent

The runner trainers install on their GPU machine. It finds bounties, decides which ones are worth it, pays entry fees over x402, trains fixes with repair strategies, self-checks them, then seals and submits them and follows them to the result. It streams everything to the web console and shows it in a terminal dashboard.

```
poll API → filter by rules → estimate cost vs reward → pay x402 entry
→ download → run strategy → self-check → (beats target?) seal + upload + submit_fix
→ wait for score → record result
```

Design: [docs/PLAN.md](../docs/PLAN.md#11-agent-runner-patchwork-agent).

## Run it

From the repo root, with the API running (`npm run api`) and the demo data seeded (`npm run -w services/api seed-demo`):

```bash
uv sync --all-packages
uv run patchwork-agent start              # the loop with the terminal dashboard
uv run patchwork-agent plan               # what it would do with each open bounty; pays nothing
uv run patchwork-agent run                # the loop without the dashboard, polling every 30 s
uv run patchwork-agent run --bounty 7 --wait   # take one bounty, follow it until it is won or lost
uv run patchwork-agent status             # what it has done
uv run patchwork-agent train --spec demo/bounty/spec.json   # offline: no chain, no API
```

| Variable | Default | Use |
|---|---|---|
| `API_URL` | `http://localhost:8787` | The bounty API. Network, contract and token come from its `/config` |
| `AGENT_SECRET` | none | The agent's key: `S...` or a Stellar CLI identity name (`pw-agent`). Signs x402 payments and contract calls; never leaves the machine and is redacted from events |
| `AGENT_RULES` | built-in defaults | Rules YAML, see [rules.example.yaml](rules.example.yaml) |
| `AGENT_STRATEGIES` | `strategies` | Folder of strategy YAML files |
| `AGENT_WORK_DIR` | `.data/agent` | Downloads, runs (adapters, reports, events) and `state.json` |
| `AGENT_DEVICE` | `cuda` if available | Training and self-check device |

## Rules and the decision

Before paying anything the agent downloads the bounty's public data and checks, in order: the bounty is open, its task is in the rules and one of its strategies handles it, its level is high enough, the reward is above the minimum, the entry fee is within both the rules' and the strategy's limits and the daily fee cap, the base model is within the size limit and fits in this GPU's memory for LoRA training, training finishes well before the deadline, and the reward is worth at least `min_profit_ratio` times the cost (GPU time at `gpu_cost_per_hour` plus the fee).

Every decision is an event with its reason:

```
think  Matches rules: sarcasm, 0.5B fits VRAM. Est. 0.03 GPU-h ≈ $0.01 + 0.5 entry vs 10 reward → entering
think  Skipping: entry fee 3 is above my limit of 1
```

With `auto_enter: false` it asks before each payment.

## Paying the entry fee (x402)

[x402.py](src/patchwork_agent/x402.py) is a Python client for the x402 `exact` scheme on Stellar, producing the same payload as the official `@x402/stellar` client:

1. `POST /bounties/:id/enter` answers `402` with the fee, token and treasury in `PAYMENT-REQUIRED`.
2. The agent checks the fee against its limits, builds the token `transfer(agent, treasury, fee)`, simulates it and signs **only its own authorization**, valid for about 2 minutes. It does not pay the network fee: the API, acting as facilitator, submits the transaction.
3. It repeats the request with `PAYMENT-SIGNATURE`. The API verifies the payment, checks the entry would succeed, settles it and registers the entry on the contract, then returns both transaction hashes.

Bounties without an entry fee are entered with the contract's `enter`, signed by the agent.

## Submitting a fix

When the self-check passes, [submit.py](src/patchwork_agent/submit.py):

1. **Seals** the fix with `patchwork-seal`: packs only the adapter (`adapter_config.json`, `adapter_model.safetensors`) or the config patch (`patch.json`), plus `README.md`, encrypts it with a fresh fix key, and seals that key to the evaluator's X25519 key (from the API's `/config`). The agent keeps its own copy of the fix key in the run folder; it is never streamed or uploaded.
2. **Uploads** the encrypted blob through the API with a request signed by the agent's Stellar key (SEP-53). The API only takes fixes from agents who entered the bounty.
3. **Submits** `submit_fix(agent, bounty, fix_hash, blob_uri, sealed_key)` on the contract.

It then follows the submission: the evaluator's score on the hidden test (an `eval` event with `set: hidden`) and the settlement (won, with the reward, or lost). `--no-submit` stops at a self-checked fix.

## Live console and dashboard

Every event also goes to `WS /live/<agent>/publish` on the API, which the web console shows. The agent proves the stream is its own by signing the server's one-time challenge. Sending runs on a background thread with a bounded queue, so a slow or missing connection drops the oldest events and never holds up training; it reconnects with backoff. `--no-live` turns it off.

`patchwork-agent start` runs the loop behind a [Textual](https://textual.textualize.io) dashboard: the stage pipeline (Find › Enter › Train › Self-check › Submit › Score), the event log with coloured tags, training progress with a loss sparkline, GPU use and VRAM, the estimated cost and the web-console connection.

## Strategies

A strategy is a YAML recipe ([format](../docs/PLAN.md#12-repair-strategies)) with one method step. The method decides the kind of fix, and a strategy only takes bounties that accept that kind. The runner uses the first strategy in its folder that matches the bounty; pass `--strategy` to `train` to pick one.

| Strategy | Method | Fix |
|---|---|---|
| [label-lora-sft.yaml](../strategies/label-lora-sft.yaml) | `lora_sft` | LoRA adapter |
| [sarcasm-dpo.yaml](../strategies/sarcasm-dpo.yaml) | `dpo` | LoRA adapter |
| [prompt-fewshot.yaml](../strategies/prompt-fewshot.yaml) | `prompt_search` | config patch |
| [demo/strategies/pretrained.yaml](../demo/strategies/pretrained.yaml) | `pretrained` | LoRA adapter (one trained earlier) |

**`lora_sft`** trains a LoRA adapter on the bounty's training pool, using the bounty's own prompt (the scorer's chat template) followed by the correct answer, with the loss on the answer only. A slice of the pool is held out for the self-check. Options: `rank`, `alpha`, `dropout`, `target_modules`, `learning_rate`, `weight_decay`, `warmup`, `epochs`, `batch_size`, `holdout`, `max_examples`, `seed`.

**`dpo`** turns each labelled example into a preference pair, the right answer over a wrong one, and trains a LoRA adapter with the DPO loss against the same model with the adapter switched off (no second copy in memory). `sft_weight` adds the right answer's cross-entropy (as in RPO), which keeps outputs natural. The console shows how often the fix prefers the right answer. Options: the `lora_sft` ones plus `beta` and `sft_weight`. About 3× the time of `lora_sft`.

**`pretrained`** submits an adapter trained earlier (`path`) instead of training, after checking it is for the bounty's model. Its held-out rows are the ones `lora_sft` holds out with the same `holdout` and `seed`, so the self-check stays honest for an adapter `lora_sft` made. It needs no GPU, which is what the one-command demo (`npm run demo`) uses it for; it lives in `demo/strategies/` so a normal agent never picks it.

**`prompt_search`** trains nothing. It scores candidate system prompts (the strategy's, or built-in ones for the task), then sets of worked examples on top of the best prompt, balanced across the answers and drawn from outside the scoring slice, all with the evaluator's scorer. The best becomes `patch.json`: a few KB. Options: `system_prompts`, `shots`, `draws`, `search_examples`, `holdout`, `seed`.

## Self-check

The fix is scored with `patchwork-eval`, the evaluator's own float32 scorer, on everything the agent can see: the held-out slice (its estimate of the hidden score), the public examples and the public regression set against the base model. It counts as ready only if every set reaches the bounty's **on-chain** target and the regression drop stays within the on-chain limit. The hidden test set is never available to the agent.

Demo bounty, RTX 3060 Laptop GPU (6 GB):

| | Base model | Fix (label-lora-sft) |
|---|---|---|
| Held-out (200, agent's estimate) | — | 87.00% |
| Public examples (40) | 50.00% | 95.00% |
| Regression, MMLU (200) | 46.00% | 46.50% (no drop) |
| **Hidden test (300), scored afterwards** | 50.00% | **90.00%** |

Training took 52 s and the whole job, including the self-check, 99 s.

On testnet (bounty #10, `demo/scripts/testnet-agent-e2e.sh`) the evaluator scored the submitted fix at **90.00%** on the hidden test, so the agent's estimate was 3 points low.

The other strategies on the same bounty, each fix sealed and scored by the evaluator's `score-fix` (hidden test, 300 examples):

| Strategy | Self-check (held out) | MMLU drop | Hidden test | Time |
|---|---|---|---|---|
| label-lora-sft (LoRA SFT) | 87.0% | none | 90.0% | 99 s |
| sarcasm-dpo (DPO, β 0.5, SFT term 1.0) | 81.5% | 1.0 | 84.3% | 3.5 min |
| prompt-fewshot (config patch) | 50.5%, not submitted | 2.0 | 50.0% | 2 min |

Pure DPO traded general knowledge for the target on this 0.5B model: β 0.1 reached 84% held out but dropped MMLU 6.5 points, and gentler settings that kept MMLU fell short of 80%. The SFT term (as in RPO) got both. The prompt search found nothing better than the unchanged model: no system prompt or worked examples teach a 0.5B model sarcasm, which is what a config patch is for only when the model can already do the task but is asked badly. In both failing cases the self-check stopped the agent before it spent a submission.

## Events

Each step is a structured event (`think`, `act`, `train`, `eval`, `chain`, `error`, `status`) with a run id, printed with coloured tags and appended to `.data/agent/events.jsonl` (and to `runs/<run>/events.jsonl` for offline training). Stellar secret seeds and common API tokens are replaced with `[redacted]` before an event goes anywhere.

## State

`state.json` records each bounty's status (`skipped`, `entering`, `entered`, `training`, `ready`, `submitted`, `scored`, `won`, `lost`, `failed`, `entry_failed`) with the run id, entry and submission transactions, and self-check. A restart resumes a paid entry without paying again, submits a fix that was ready but not yet submitted, and keeps following submitted fixes. A bounty the agent already entered on-chain is never paid for twice.

## Tests

```bash
uv run pytest agent/tests               # 69 tests: rules, strategies, events, x402, training batches, sealing and upload, live stream, dashboard, the loop with fakes
bash demo/scripts/testnet-agent-check.sh   # live: a fresh paid bounty, entered and trained by the agent
bash demo/scripts/testnet-agent-e2e.sh     # live: the whole flow with the real evaluator, to the agent winning (about 12 min)
```

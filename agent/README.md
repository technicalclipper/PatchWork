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

1. **Seals** the adapter with `patchwork-seal`: packs only `adapter_config.json`, `adapter_model.safetensors` and `README.md`, encrypts it with a fresh fix key, and seals that key to the evaluator's X25519 key (from the API's `/config`). The agent keeps its own copy of the fix key in the run folder; it is never streamed or uploaded.
2. **Uploads** the encrypted blob through the API with a request signed by the agent's Stellar key (SEP-53). The API only takes fixes from agents who entered the bounty.
3. **Submits** `submit_fix(agent, bounty, fix_hash, blob_uri, sealed_key)` on the contract.

It then follows the submission: the evaluator's score on the hidden test (an `eval` event with `set: hidden`) and the settlement (won, with the reward, or lost). `--no-submit` stops at a self-checked fix.

## Live console and dashboard

Every event also goes to `WS /live/<agent>/publish` on the API, which the web console shows. The agent proves the stream is its own by signing the server's one-time challenge. Sending runs on a background thread with a bounded queue, so a slow or missing connection drops the oldest events and never holds up training; it reconnects with backoff. `--no-live` turns it off.

`patchwork-agent start` runs the loop behind a [Textual](https://textual.textualize.io) dashboard: the stage pipeline (Find › Enter › Train › Self-check › Submit › Score), the event log with coloured tags, training progress with a loss sparkline, GPU use and VRAM, the estimated cost and the web-console connection.

## Strategies

A strategy is a YAML recipe ([format](../docs/PLAN.md#12-repair-strategies)). This step supports `lora_sft` with a `lora_adapter` deliverable; [strategies/label-lora-sft.yaml](../strategies/label-lora-sft.yaml) is the demo strategy.

**`lora_sft`** trains a LoRA adapter on the bounty's training pool, using the bounty's own prompt (the scorer's chat template) followed by the correct answer, with the loss on the answer only. A slice of the pool is held out for the self-check. Options: `rank`, `alpha`, `dropout`, `target_modules`, `learning_rate`, `weight_decay`, `warmup`, `epochs`, `batch_size`, `holdout`, `max_examples`, `seed`.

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

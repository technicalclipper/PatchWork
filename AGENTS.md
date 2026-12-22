# AGENTS.md

How to set up, run and work on Patchwork. For judges, contributors and coding agents.

## Prerequisites

| Tool | Version used |
|---|---|
| Rust + `wasm32v1-none` target | 1.100 |
| Stellar CLI | 30.0 |
| Node.js | 26 |
| Python | 3.12 |
| uv | 0.13 |

```bash
rustup target add wasm32v1-none
```

## Setup

```bash
git clone https://github.com/technicalclipper/PatchWork.git
cd PatchWork
cp .env.example .env
```

Create and fund testnet identities with the Stellar CLI (keys stay in the CLI's local key store):

```bash
stellar keys generate pw-owner --network testnet --fund
stellar keys generate pw-agent --network testnet --fund
stellar keys generate pw-evaluator --network testnet --fund
stellar keys generate pw-treasury --network testnet --fund
```

Put the public addresses (`stellar keys address <name>`) in `.env`.

## Testnet deployment

The contract is already deployed; IDs are in [deployments/testnet.json](deployments/testnet.json). To use it from the CLI, add aliases:

```bash
stellar contract alias add patchwork-bounty --id CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH --network testnet
stellar contract alias add pwusd --id CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD --network testnet
```

To deploy your own copy instead:

```bash
# 1. Test dollar token (PWUSD) and funds
stellar keys generate pw-usdc-issuer --network testnet --fund
ISSUER=$(stellar keys address pw-usdc-issuer)
stellar contract asset deploy --asset "PWUSD:$ISSUER" --source pw-usdc-issuer --network testnet --alias pwusd
for a in pw-owner pw-agent pw-treasury; do
  stellar tx new change-trust --source $a --line "PWUSD:$ISSUER" --network testnet
done
stellar contract invoke --id pwusd --source pw-usdc-issuer --network testnet -- mint --to $(stellar keys address pw-owner) --amount 100000000000
stellar contract invoke --id pwusd --source pw-usdc-issuer --network testnet -- mint --to $(stellar keys address pw-agent) --amount 1000000000

# 2. Bounty contract (admin and treasury: pw-treasury, evaluator: pw-evaluator)
stellar contract build
stellar contract deploy --wasm target/wasm32v1-none/release/patchwork_bounty.wasm \
  --source pw-treasury --network testnet --alias patchwork-bounty -- \
  --admin $(stellar keys address pw-treasury) --evaluator $(stellar keys address pw-evaluator) \
  --treasury $(stellar keys address pw-treasury) --token $(stellar contract alias show pwusd --network testnet)
```

Then run the end-to-end smoke test (takes about 6 minutes because it waits for the bounty deadline):

```bash
bash demo/scripts/testnet-smoke.sh
```

## How to run

> To be filled in as each part lands. The final version will have one command that starts the full demo.

| Part | Command |
|---|---|
| Contract tests | `cargo test -p patchwork-bounty` |
| Contract build | `stellar contract build` (outputs `target/wasm32v1-none/release/patchwork_bounty.wasm`) |
| Testnet smoke test | `bash demo/scripts/testnet-smoke.sh` |
| Python setup | `uv sync --all-packages` (PyTorch for CUDA 12.4; set `HF_HOME=.data/hf` to keep model downloads in the project) |
| Scoring tests | `uv run pytest packages/patchwork-eval/tests` |
| Score a model | `uv run patchwork-eval --model Qwen/Qwen2.5-0.5B-Instruct --task sarcasm --data demo/bounty/public_examples.jsonl` |
| Rebuild demo data | `uv run python demo/scripts/build_demo_data.py` |
| Demo baseline | `uv run python demo/scripts/run_baseline.py` |
| Evaluator key | `uv run patchwork-evaluator keygen` (stores the secret in `.env`, prints the public key agents seal to) |
| Seal an adapter | `uv run patchwork-seal seal --adapter DIR --to $(uv run patchwork-evaluator pubkey) --out .data/fix` |
| Audit a finished bounty (no keys) | `uv run patchwork-evaluator audit <id> [--owner-key FILE]`, or open `/verify/<id>` in the web app |
| Score a sealed fix offline | `uv run patchwork-evaluator score-fix --spec demo/bounty/spec.json --hidden demo/bounty/hidden/test.jsonl --blob patchwork://fixes/<hash>.sealed --sealed-key <hex> --fix-hash <hex>` |
| Untrained test adapter | `uv run python demo/scripts/make_test_adapter.py` (scores exactly the baseline; checks the whole path) |
| Evaluator (register, score, settle, reveal, run) | see [services/evaluator/README.md](services/evaluator/README.md) |
| Evaluator tests | `uv run pytest services/evaluator/tests` |
| Testnet end-to-end (real evaluator, about 8 min) | `bash demo/scripts/testnet-e2e.sh` |
| Node setup | `npm install` (Node 26 runs the TypeScript directly) |
| API | `npm run -w services/api seed-demo` once, then `npm run api` (http://localhost:8787). Endpoints in [services/api/README.md](services/api/README.md) |
| API tests | `npm test -w services/api` and `npm run typecheck` |
| API live check (API running, about 7 min) | `bash demo/scripts/testnet-indexer-check.sh` |
| Pay an entry fee over x402 | `node services/api/src/cli.ts enter <bounty> --as pw-agent` (needs `EVALUATOR_SECRET` on the API and a synced clock). Live check: `bash demo/scripts/testnet-x402-check.sh` |
| Sample live-console run | `node services/api/src/cli.ts live-demo --as pw-agent`, then watch `ws://localhost:8787/live/<agent>` |
| Agent setup | `uv sync --all-packages`; set `AGENT_SECRET=pw-agent` in `.env` (see [agent/README.md](agent/README.md)) |
| Agent with the dashboard | `uv run patchwork-agent start` |
| Agent: what it would do | `uv run patchwork-agent plan` (API running, demo data seeded; pays nothing) |
| Agent: the loop | `uv run patchwork-agent run` (or `--bounty N --wait` for one bounty, followed to the result). Live check: `bash demo/scripts/testnet-agent-check.sh` |
| Full flow on testnet (owner, evaluator, agent, web viewer; about 12 min) | `bash demo/scripts/testnet-agent-e2e.sh` (API running, demo data seeded) |
| Web app | `npm run web` (http://localhost:3000; reads the API at `API_URL`, default http://localhost:8787). See [apps/README.md](apps/README.md) |
| Web tests and build | `npm run test:web` (includes cross-checks against the Python sealing code) and `npm run web:build` |
| Create a bounty with the web app's code, no browser | `node apps/web/scripts/create-bounty.ts --fresh` (new funded account) or `--owner pw-owner` |
| Open a delivered fix with the web app's code | `node apps/web/scripts/open-fix.ts <bounty> <owner key file> [out.zip]` |
| Watch the live console with sample events | Open http://localhost:3000/agent/live (Training role, following the agent), then `node services/api/src/cli.ts live-demo --as pw-agent --interval 2500` |
| Agent: train offline | `uv run patchwork-agent train --spec demo/bounty/spec.json` (no chain or API; about 2 min on an RTX 3060) |
| Agent: try another strategy | add `--strategy strategies/sarcasm-dpo.yaml` (DPO, about 4 min) or `--strategy strategies/prompt-fewshot.yaml` (config patch, about 2 min) |
| Agent tests | `uv run pytest agent/tests` |

## Environment variables

All variables are listed with comments in [.env.example](.env.example). No secrets are committed: secret keys come from the Stellar CLI key store or a local `.env`.

## Conventions

- Plan and design: [docs/PLAN.md](docs/PLAN.md). Follow its trust model and event names.
- Scores are integers in basis points (`8500` = 85.00%).
- Only hashes and URIs go on-chain; models, adapters and datasets stay off-chain.
- Scoring must be deterministic (no LLM-as-judge), so anyone can reproduce it.
- Never put secrets in logs, the live event stream or the repo.

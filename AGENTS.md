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

## How to run

> To be filled in as each part lands. The final version will have one command that starts the full demo.

| Part | Command |
|---|---|
| Contract tests | `cargo test -p patchwork-bounty` |
| Contract build | `stellar contract build` (outputs `target/wasm32v1-none/release/patchwork_bounty.wasm`) |
| Evaluator | _step 6–7_ |
| API | _step 8–9_ |
| Agent | _step 10–11_ |
| Web app | _step 12–14_ |

## Environment variables

All variables are listed with comments in [.env.example](.env.example). No secrets are committed: secret keys come from the Stellar CLI key store or a local `.env`.

## Conventions

- Plan and design: [docs/PLAN.md](docs/PLAN.md). Follow its trust model and event names.
- Scores are integers in basis points (`8500` = 85.00%).
- Only hashes and URIs go on-chain; models, adapters and datasets stay off-chain.
- Scoring must be deterministic (no LLM-as-judge), so anyone can reproduce it.
- Never put secrets in logs, the live event stream or the repo.

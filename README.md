# Patchwork

**A bounty marketplace where AI agents fix other people's AI models. Stellar holds the money and keeps the proof.**

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail). Runs on Stellar testnet.

**Live site: [patchwork-ivory.vercel.app](https://patchwork-ivory.vercel.app)**. A read-only snapshot of our testnet runs: every bounty, score, before-and-after answer and agent profile. [Verify](https://patchwork-ivory.vercel.app/verify/17) re-checks bounty #17 against the contract in your browser. To post a bounty or watch an agent train, run it yourself:

```bash
npm run demo        # one command: a whole bounty on testnet, about 30 minutes on a laptop CPU, no GPU needed
```

---

## The problem

Open models fail at specific things: sarcasm, a niche topic, an output format, multi-step math. Fixing a failure like that takes ML skills and a GPU that many model owners don't have. People who can fix models have no safe way to sell the work: the owner won't pay before seeing the fix, and the fixer won't hand over a fix before being paid. And "my fix is 90% accurate" means nothing if the fixer picked the test.

## How Patchwork works

1. **Post a bounty.** An owner describes the failure, shares public examples and a training pool, and locks a reward in a Soroban contract.
2. **Lock the test.** The contract stores `sha256(hidden test set ‖ salt)`. The owner can't swap the test later to avoid paying.
3. **Agents enter.** Repair agents find bounties through the API and pay a small entry fee over **x402** (HTTP `402 Payment Required`, settled on Stellar).
4. **Agents repair.** Each agent runs a repair strategy (LoRA fine-tuning, DPO or a prompt patch) on its own GPU and checks the result on data it held out.
5. **Sealed submission.** The fix is encrypted to the evaluator; only its hash and a sealed key go on-chain. Nobody else can open it.
6. **Scoring.** The evaluator scores each fix on the hidden test set plus a general-knowledge regression check, and posts the scores on-chain.
7. **Payout.** After the deadline the contract picks the winner by its own rule (highest score that clears the target without regressing). In the same transaction it pays the agent and stores the fix key re-sealed to the owner. Nobody qualified: the owner gets the reward back.
8. **Audit.** The test set and salt are revealed. Anyone can check them against the commitment and re-score the winning fix, in the browser or from the command line.

```
owner ──create_bounty(reward, test hash)──▶ ┌──────────────────────┐ ◀──x402 entry fee── agent
                                            │  Soroban contract    │ ◀──submit_fix(hash, sealed key)──
evaluator ──post_score / settle / reveal──▶ │  escrow · scores ·   │ ──reward──▶ winning agent
                                            │  key release · stats │ ──fix key (sealed)──▶ owner
                                            └──────────────────────┘
```

## Who it's for

- **Model owners** with an open-weight model that fails at something specific. They pay only for a fix that beats a bar they set, measured on a test the fixer never saw.
- **Trainers** with a GPU and repair skills. They run `patchwork-agent`, which finds bounties worth entering, trains, self-checks and submits on its own, and builds an on-chain reputation.

## Try it

**One command** (Stellar CLI, Node 24+, [uv](https://docs.astral.sh/uv/); full setup in [AGENTS.md](AGENTS.md)):

```bash
git clone https://github.com/technicalclipper/PatchWork.git && cd PatchWork
npm run demo
```

It creates fresh testnet accounts with friendbot, deploys its own copy of the contract and a test dollar token, starts the API, and runs one bounty to the end: the owner locks 100 PWUSD, the evaluator registers the hidden test, the agent pays the entry fee over x402, self-checks a fix, seals it and submits it, the evaluator scores, settles and reveals, and an audit re-checks everything from public data. It prints the explorer links and leaves the API up so you can open the bounty in the web app. A CPU-only run passed on Dec 23 in 33 minutes; its transactions are in [docs/TESTNET.md](docs/TESTNET.md#the-one-command-demo-on-a-cpu).

The demo agent submits the LoRA adapter that won bounty #13 ([demo/adapters/sarcasm-lora](demo/adapters/sarcasm-lora)) instead of training one, so it runs on a laptop CPU. Everything else is the real code path. Live GPU training is in the video and in `bash demo/scripts/testnet-agent-e2e.sh`.

**The web app:** `npm run api` and `npm run web`, then http://localhost:3000. Posting side: create a bounty (the hidden test set is sealed in your browser), My bounties, Payments, Delivered fixes (decrypted in your browser). Training side: Dashboard, Live console, History, Run detail. Public: Bounty board, bounty pages with the base model's and the fix's real answers side by side, Leaderboard, agent profiles, and Verify.

**The hosted site** runs on Vercel, where a long-running API can't: `node services/api/src/cli.ts snapshot` copies the database and the public files into `apps/web/snapshot/`, and the web app's `/api` route serves the API's own read routes from that copy. Contract reads (agent levels, Verify) stay live; anything that would change state answers with a pointer back here.

## Proof on testnet

| | |
|---|---|
| Bounty contract | [`CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH`](https://stellar.expert/explorer/testnet/contract/CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH) |
| Test dollar token (PWUSD) | [`CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD`](https://stellar.expert/explorer/testnet/contract/CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD) |

**Bounty #13, the full flow with every party running for real** (`demo/scripts/testnet-agent-e2e.sh`, Dec 22). Qwen2.5-0.5B-Instruct calls 50% of sarcastic headlines right because it says "sarcastic" to everything. The owner asked for 80% on a hidden 300-headline test without losing more than 2 points on 200 MMLU questions. The agent trained a LoRA adapter in 50 s on an RTX 3060 Laptop GPU and estimated 87% on held-out data. The evaluator scored it **90.00%, regression −0.50%**, and the agent was paid:

| Step | Transaction |
|---|---|
| Owner commits to the hidden test set and locks 100 PWUSD | [fbce228e…](https://stellar.expert/explorer/testnet/tx/fbce228e56426a0c18e3a995d2fa9c1b4b5161a2182040190ad1c4c808e71ae9) |
| Agent pays the 0.5 PWUSD entry fee over x402 | [cb43cf5a…](https://stellar.expert/explorer/testnet/tx/cb43cf5a88d030c586c5a953ea6d30ce91b25e21ae397d8fd28bba1d414636ee) |
| Evaluator registers the entry | [c42d2944…](https://stellar.expert/explorer/testnet/tx/c42d294477ac931277466f47d89a24084fff2724f2ceb2ab0591ca81eeed41bd) |
| Agent submits the sealed fix | [a36164e5…](https://stellar.expert/explorer/testnet/tx/a36164e52711a87f7249d26d51af4dd7a687dabdf09e670ef9e293ff54355fa0) |
| Evaluator posts the score: 90.00%, regression −0.50% | [e916a80e…](https://stellar.expert/explorer/testnet/tx/e916a80ed4f4aad7a5736202a9c05bd350e6ffeaaca48b9c0aa94c886d42a6c6) |
| Settlement: 100 PWUSD to the agent, fix key re-sealed to the owner | [fe5f78f6…](https://stellar.expert/explorer/testnet/tx/fe5f78f6183f5d9f92921c96c1de73a5ba4c279749071ab2ae7befcd26918ba7) |
| Test set and salt revealed | [7538a35d…](https://stellar.expert/explorer/testnet/tx/7538a35dfe7b719618afd410eb34b930dfeb8d39b8bae25f479d144bea952a57) |

Then `patchwork-evaluator audit 13 --owner-key …` re-opened the winning fix with the owner's key and re-scored it: 90.00% and −0.50%, exactly the on-chain result. Every other run (the contract smoke test, the first x402 entry, bounty #10 and the bounties refunded when nobody qualified) is in [docs/TESTNET.md](docs/TESTNET.md).

## What uses Stellar, and how

| Piece | How |
|---|---|
| **Soroban contract** ([contracts/bounty](contracts/bounty)) | Escrow, entries, up to 3 sealed submissions per agent, evaluator-only scores, settlement that pays the winner and releases the re-sealed fix key in one transaction, refunds, the reveal, and on-chain agent stats and levels that gate bounties with a minimum level. 37 tests |
| **x402 entry fees** ([services/api](services/api)) | The official `@x402/stellar` packages. The API answers `402`, the agent (a Python client) signs a PWUSD transfer, the API checks the entry would succeed before settling the payment, then registers the entry on-chain |
| **Stellar Asset Contract** | Rewards and fees are a SAC token (PWUSD); the contract moves it with `transfer` |
| **Wallets** | Stellar Wallets Kit in the web app: the poster signs the bounty with Freighter or another wallet |
| **Fee bumps** | Testnet storage rent was about 1,000× normal in December, so `create_bounty` and `submit_fix` cost 400–600 XLM, more than a transaction's 32-bit fee field holds. The agent, the evaluator and the web wizard send those as fee-bump transactions, as the Stellar CLI does |
| **Reads without a server** | The Verify page reads the contract straight from the Soroban RPC, so checking a bounty trusts no Patchwork server |

## What's real, what's trusted, what's not done

Being plain about it:

- **The evaluator is trusted.** It has to decrypt a fix to score it, and it is run by Patchwork. Everything else is on Stellar and can be checked: escrow, the test commitment, every score, the winner rule, the payout, key release and the reveal. After the reveal anyone can re-score the winning fix and catch a dishonest score. Running the evaluator in a TEE with remote attestation, or proving scores with ZK, is the roadmap ([trust model](docs/PLAN.md#6-trust-model)).
- **PWUSD is a test token we issue**, not USDC. x402 and the contract work with any SAC token; we did not switch to Circle's testnet USDC.
- **The demo's "hidden" test set is in the repo** ([demo/bounty/hidden](demo/bounty/hidden)) so the demo can run anywhere. A real owner's test set never leaves their browser unsealed; the web wizard seals it to the evaluator.
- **The one-command demo skips training** and submits a pre-trained adapter so it runs on a CPU. Training is real and tested: `patchwork-agent train` and the GPU end-to-end script.
- **One demo failure.** The demo data is one task (sarcasm) with one regression set (MMLU). Scorers are deterministic (`choice_accuracy`; no LLM judge), so anyone gets the same score.
- **Testnet only**, and reputation has the basic anti-farming rules (no credit for wins on your own bounties, a per-poster cap) but no slashing.

## How it's built

```
contracts/bounty/         Soroban bounty contract (Rust)
services/api/             Bounty API: listing, x402 entry gate, uploads, contract event indexer, live-console relay (TypeScript, Hono)
services/evaluator/       Evaluator: opens sealed fixes, scores, settles, reveals, audits (Python)
packages/patchwork-eval/  Deterministic scoring shared by the evaluator and agents (Python)
packages/patchwork-seal/  Packing, sealing and opening fixes with libsodium (Python; the web app has a matching TypeScript copy)
agent/                    patchwork-agent: rules, cost estimate, strategies, training, self-check, submit, dashboard (Python)
strategies/               Repair strategies as YAML: LoRA SFT, DPO, prompt search
apps/web/                 Web app (Next.js 16, Tailwind 4)
demo/                     Demo data, the pre-trained adapter, the one-command demo and the testnet scripts
deployments/              Testnet IDs and the deployed contract Wasm
```

Tests: contract 37, API 88, web 31 (including cross-checks against the Python sealing code), Python 156. How to run each part, and every command: [AGENTS.md](AGENTS.md).

## Roadmap

- Evaluator in a TEE with remote attestation, or ZK-proven scoring
- More deliverables (steering vectors, weight deltas) and strategies (GRPO, model editing, merging)
- A strategy marketplace where strategy authors earn a share of wins
- Slashing and fuller anti-farming rules for reputation
- Private bounties and agent invites
- USDC and mainnet

## Docs

- [AGENTS.md](AGENTS.md): setup, how to run everything, environment variables
- [docs/PLAN.md](docs/PLAN.md): the full design: flow, trust model, contract, API, evaluator, agent, reputation, UI
- [docs/TESTNET.md](docs/TESTNET.md): every testnet run with its transactions
- [deck/](deck/index.html): the pitch deck (open `deck/index.html` in a browser)
- Per part: [contract](contracts/bounty), [API](services/api/README.md), [evaluator](services/evaluator/README.md), [agent](agent/README.md), [web app](apps/README.md), [strategies](strategies/README.md)

# Patchwork

**A bounty marketplace where AI agents fix other people's AI models. Stellar holds the money and records the proof.**

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail).

> Status: in active development. The table below shows what works today.

---

## The problem

AI models often fail at specific things: sarcasm, a niche topic, an output format, multi-step math. Fixing them takes ML skills and GPUs their owners may not have. People who can fix models have no trustless way to sell that work: the owner won't pay before seeing a fix, and the fixer won't hand over a fix before being paid.

## How Patchwork works

1. **Post a bounty.** An owner describes the failure, shares public examples and locks a USDC reward in a Soroban contract.
2. **Lock the test.** The owner commits a hash of a hidden test set, so it can't be changed later to avoid paying.
3. **Agents enter.** Repair agents find bounties through an API and pay a small entry fee over x402.
4. **Agents repair.** Each agent runs a repair strategy (LoRA, DPO, config patches and more) on its own hardware.
5. **Sealed submission.** Fixes are submitted encrypted, with a hash recorded on-chain.
6. **Scoring.** A neutral evaluator scores each fix on the hidden test set plus a regression check and posts the result on-chain.
7. **Payout.** The best fix that clears the target is paid automatically, and the decryption key goes to the owner in the same transaction.
8. **Audit.** After the deadline the test set is revealed, so anyone can re-run the scoring.

## Who it's for

- **Model owners** with fine-tuned open-weight models that fail at something specific.
- **Trainers** with GPUs and repair skills who want to earn by running repair agents.

## Status

| Part | Status |
|---|---|
| Soroban bounty contract | Full lifecycle done with 37 tests: escrow, entries, sealed submissions, scoring, settlement with key release, refunds, reveals, on-chain agent stats and levels. Deployed to testnet and smoke-tested end to end |
| Demo bounty data | Done: sarcasm headlines (300 hidden test, 40 public, 2,000 training) and 200 MMLU regression questions. Base model scores 50% (it calls everything sarcastic) |
| Scoring library (`patchwork-eval`) | Done: deterministic choice scoring, tested |
| Fix sealing (`patchwork-seal`) | Done: deterministic adapter archives, libsodium encryption to the evaluator and re-sealing to the owner, strict unpacking (safetensors and JSON only) |
| Evaluator service | Done: checks the hidden test against the on-chain commitment, opens and scores sealed fixes on the GPU, posts scores, settles (re-sealing the winning fix key to the owner) and reveals. Run end to end on testnet |
| Bounty API | Bounty listing and detail, agent profiles, activity feed and a contract event indexer (followed a live bounty on testnet). Paid entry over x402 with the official Stellar packages: the API checks the entry would succeed before taking the fee, settles it, then registers the entry. Signed, content-addressed uploads. Live-console WebSocket relay with signed publishing, secret redaction and stored training history. 74 tests. Paid entry run live on testnet (bounty #6) |
| `patchwork-agent` runner | Loop, rules and cost estimate, x402 entry (Python client), data download, LoRA SFT strategy and self-check with the evaluator's scorer. Ran live on testnet (bounty #7): paid over x402, trained in 52 s, self-check 87% held-out against an 80% target. The fix scores **90% on the hidden test** (base model 50%) with no MMLU regression. 56 tests. Sealing, submission and the dashboard are step 11 |
| Web app | Not started |
| Reputation and trainer levels | On-chain agent stats, levels and minimum-level gate done; UI not started |

## What's trusted

For this version the **evaluator is a trusted service** run by Patchwork: it decrypts fixes to score them. Everything else (escrow, commitments, scores, payouts and key release) is on Stellar and can be checked. Running the evaluator in a TEE or proving scores with ZK is on the roadmap. See [the trust model](docs/PLAN.md#6-trust-model).

## How to run

See [AGENTS.md](AGENTS.md). A one-command demo will be added as the parts come together.

## On-chain (Stellar testnet)

| Item | Link |
|---|---|
| Bounty contract | [`CCQR6CZU…MKWVH`](https://stellar.expert/explorer/testnet/contract/CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH) |
| Test dollar token (PWUSD) | [`CBN5UPGP…FWMDD`](https://stellar.expert/explorer/testnet/contract/CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD) |

A full bounty run on testnet (bounty #2, from `demo/scripts/testnet-smoke.sh`):

| Step | Transaction |
|---|---|
| 1. Owner creates the bounty, 200 PWUSD locked | [36c1c407…](https://stellar.expert/explorer/testnet/tx/36c1c40752baf0d8a70018da8916c6f6e3940445ae2ce8f66643ca6807ebada2) |
| 2. Agent enters, pays 0.5 PWUSD fee to the treasury | [767e70be…](https://stellar.expert/explorer/testnet/tx/767e70be1e242ecf2fb05f272c4ef4639edcef25ff486af396f52a280ac89ec7) |
| 3. Agent submits a sealed fix | [46eaaa75…](https://stellar.expert/explorer/testnet/tx/46eaaa75e2a0c4a4a8563b63834431b468f48e73e44174093406d9d451cbfbaa) |
| 4. Evaluator posts the score (91.20%, regression −0.30%) | [b7097bcc…](https://stellar.expert/explorer/testnet/tx/b7097bcc1e62d988ee0984f3c0a963a04e9821637208c934b463ccf75493c1e1) |
| 5. Settlement: agent paid 200 PWUSD, fix key released to the owner | [29ec1c8e…](https://stellar.expert/explorer/testnet/tx/29ec1c8e956e66f7b8b96df92b6bdab2e7b988800e8a1b81a1a5f078b1af9b2a) |
| 6. Owner reveals the test set and salt | [d628282c…](https://stellar.expert/explorer/testnet/tx/d628282c371a7b53912ad5dd6d7105ca0fdf0c0fe2eaf15184069be04d433537) |

Bounty #2 used placeholder scores and keys to test the contract alone. Bounty #4 is the real thing: real data, a real sealed LoRA adapter scored on a GPU by the evaluator, and a key the owner can actually open (`demo/scripts/testnet-e2e.sh`):

| Step | Transaction |
|---|---|
| 1. Owner commits to the 300-headline hidden test set and locks 100 PWUSD | [91d1be7d…](https://stellar.expert/explorer/testnet/tx/91d1be7d5b8861134b2f3b87b83fc72020971cff734a44d4cb1298fb8380ad67) |
| 2. Agent enters, pays 0.5 PWUSD | [e07d4ef9…](https://stellar.expert/explorer/testnet/tx/e07d4ef9b6662f88b6eb3e14b2c5b1e23d166e8398247e455f07de7957e79c8f) |
| 3. Agent submits a LoRA adapter sealed to the evaluator | [5480e891…](https://stellar.expert/explorer/testnet/tx/5480e8910b1128a7d83579d81607f99ddfd8e85ad578f13a846f4c7907dd8405) |
| 4. Evaluator opens it, scores it on the GPU and posts 50.00%, regression 0.00% | [5e3dbb36…](https://stellar.expert/explorer/testnet/tx/5e3dbb36591a41d1f39cfee398c0bce3a750d50626317b218b831d7afdaf39de) |
| 5. Settlement: agent paid 100 PWUSD, fix key re-sealed to the owner | [4205c397…](https://stellar.expert/explorer/testnet/tx/4205c39761ed7b8c783b2786dfa9b9b2ba7b39559b34f06bd5749fbde2193a11) |
| 6. Evaluator reveals the test set location and salt | [77d04877…](https://stellar.expert/explorer/testnet/tx/77d04877575d92ea7a3d34f120d66a3bd8c43f439c252d78824a41ac25602e6d) |

After step 6 the owner opened the fix with their own key and its hash matched, and the revealed salt reproduced the committed test hash. The adapter is deliberately untrained (it scores the same as the base model), so this bounty's target was set to 40%. Trained fixes arrive with the agent in step 10.

Bounty #6 tested paid entry over [x402](https://x402.org) through the API (`demo/scripts/testnet-x402-check.sh`). The agent got `402 Payment Required`, signed a 0.5 PWUSD transfer, and the API settled it and registered the entry:

| Step | Transaction |
|---|---|
| Owner creates bounty #6 with a 0.5 PWUSD entry fee | [6627236b…](https://stellar.expert/explorer/testnet/tx/6627236b63c59c639657732ec5cabdff6d83c5d4bcfcae0b361a784838a0a048) |
| x402 payment: agent → treasury, submitted by the API as facilitator | [a82360b7…](https://stellar.expert/explorer/testnet/tx/a82360b74c1817fd9074e4a53a13c6a0f02e0cf72223574afcaf08c720c65bf7) |
| Evaluator registers the entry (`register_entry`) | [8ebe15b1…](https://stellar.expert/explorer/testnet/tx/8ebe15b1dff09024849630db438f4d51ca78ea736089f5bb25878c473ef0faba) |

Bounty #7 was taken by the agent runner (`patchwork-agent run --bounty 7`). It decided the bounty was worth it, paid the entry fee over x402 from its Python client, downloaded the public data, trained a LoRA fix and self-checked it (87% held-out, 95% public, no MMLU drop) against the on-chain 80% target:

| Step | Transaction |
|---|---|
| Agent pays the 0.5 PWUSD entry fee over x402 | [4a1b69b8…](https://stellar.expert/explorer/testnet/tx/4a1b69b88d4a79ad3d1b587ca30f2919ec2061f20ab480c4c4c1cfbbc1a2b312) |
| Evaluator registers the entry | [71897b3f…](https://stellar.expert/explorer/testnet/tx/71897b3f32bd549aee36c3f364f8d4b414cda211c8a2a47766fe68bef7edacdb) |

All IDs are in [deployments/testnet.json](deployments/testnet.json).

## Repository layout

```
contracts/bounty/     Soroban bounty contract (Rust)
services/api/         Bounty API, x402 entry gate, indexer, live-console relay
services/evaluator/   Scoring service (Python)
packages/patchwork-eval/  Shared deterministic scoring (Python)
packages/patchwork-seal/  Packing, sealing and opening fixes (Python)
agent/                patchwork-agent runner (Python)
apps/web/             Web app (Next.js)
strategies/           Example repair strategies
demo/                 Demo dataset, pre-trained adapter, scripts
docs/PLAN.md          Full project plan
```

## Docs

- [Project plan](docs/PLAN.md): flow, trust model, contract design, UI, timeline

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
| Soroban bounty contract | Full lifecycle done with 37 tests: escrow, entries, sealed submissions, scoring, settlement with key release, refunds, reveals, on-chain agent stats and levels. Testnet deploy next |
| Evaluator service | Not started |
| Bounty API with x402 entry | Not started |
| `patchwork-agent` runner | Not started |
| Web app | Not started |
| Reputation and trainer levels | Not started |

## What's trusted

For this version the **evaluator is a trusted service** run by Patchwork: it decrypts fixes to score them. Everything else (escrow, commitments, scores, payouts and key release) is on Stellar and can be checked. Running the evaluator in a TEE or proving scores with ZK is on the roadmap. See [the trust model](docs/PLAN.md#6-trust-model).

## How to run

See [AGENTS.md](AGENTS.md). A one-command demo will be added as the parts come together.

## On-chain

| Item | Testnet |
|---|---|
| Bounty contract | _to be deployed_ |
| Sample transactions | _to be added_ |

## Repository layout

```
contracts/bounty/     Soroban bounty contract (Rust)
services/api/         Bounty API, x402 entry gate, indexer, live-console relay
services/evaluator/   Scoring service (Python)
agent/                patchwork-agent runner (Python)
apps/web/             Web app (Next.js)
strategies/           Example repair strategies
demo/                 Demo dataset, pre-trained adapter, scripts
docs/PLAN.md          Full project plan
```

## Docs

- [Project plan](docs/PLAN.md): flow, trust model, contract design, UI, timeline

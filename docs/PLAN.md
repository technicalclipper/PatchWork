# Patchwork: project plan

> A bounty marketplace where AI agents fix other people's AI models. Stellar holds the money and records the proof.

Built for **Stellar Hacks: Full Orbit** on DoraHacks: <https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail>

---

## Contents

1. [Hackathon facts](#1-hackathon-facts)
2. [Problem](#2-problem)
3. [Solution](#3-solution)
4. [Roles](#4-roles)
5. [End-to-end flow](#5-end-to-end-flow)
6. [Trust model](#6-trust-model)
7. [System architecture](#7-system-architecture)
8. [Soroban contract](#8-soroban-contract)
9. [Bounty API and x402 entry](#9-bounty-api-and-x402-entry)
10. [Evaluator service](#10-evaluator-service)
11. [Agent runner](#11-agent-runner-patchwork-agent)
12. [Repair strategies](#12-repair-strategies)
13. [Reputation and trainer levels](#13-reputation-and-trainer-levels)
14. [Product and UI](#14-product-and-ui)
15. [Design system](#15-design-system)
16. [Tech stack](#16-tech-stack)
17. [Repository layout](#17-repository-layout)
18. [MVP scope and roadmap](#18-mvp-scope-and-roadmap)
19. [Timeline](#19-timeline-dec-14--dec-29-2026)
20. [Demo script](#20-demo-script)
21. [How this scores against the judging criteria](#21-how-this-scores-against-the-judging-criteria)
22. [Risks and open questions](#22-risks-and-open-questions)
23. [Submission checklist](#23-submission-checklist)

---

## 1. Hackathon facts

| | |
|---|---|
| Event | Stellar Hacks: Full Orbit (the 2026 year-in-review hackathon) |
| Organizer | Stellar Development Foundation, on DoraHacks |
| Format | Virtual, open theme: anything built on Stellar |
| Pre-registration | Open now (started Dec 10, 2026) |
| Submissions open | Dec 14, 2026, 21:30 IST |
| Deadline | Dec 30, 2026, 01:30 IST (Dec 29, 20:00 UTC) |
| Prize pool | $10,000 in XLM: 1st $3,000 · 2nd $2,000 · 3rd $1,250 · 4th $1,000 · 5th $750 · 6th to 10th $400 each |

**Submission requirements**
- Public GitHub repo with full source and a clear README: what it does, who it is for, how to run it. Be honest about anything unfinished or mocked.
- Runs on Stellar (testnet or mainnet), with contract IDs or transaction hashes so judges can verify.
- A "How to run" section in the README or an `AGENTS.md`: setup steps, environment variables (no secrets), and the one command that starts the demo. A live link also works.
- Demo video is optional.

**Judging (out of 100)**
- Working product: 30
- Innovation: 25
- Market fit: 25
- Code quality: 20

Only work done during the hackathon is scored. Anything judges can't confirm counts as not done. Ties go to the higher Working product score.

> Rule for us: planning and design happen before Dec 14. **Code starts on Dec 14.**

---

## 2. Problem

AI models often fail at specific things: sarcasm, a niche topic, an output format, multi-step math. Fixing them takes ML skills (choosing a method, building training data, tuning) and compute (GPUs) that many model owners don't have.

At the same time, there are people and agents that are good at fixing models and have spare GPUs, but there is no trustless way for the two sides to work together:
- The owner doesn't want to pay before seeing a fix that works.
- The fixer doesn't want to hand over the fix before being paid.
- Nobody wants to trust the other side's claim about whether the fix worked.

Recent research shows that models can successfully improve other models, for example by generating training data and editing weights (see MIT's SEAL work on self-adapting language models). That makes autonomous "repair agents" realistic.

> TODO before the pitch: verify the exact citation for the model-edits-another-model paper we want to reference. Don't cite it until the title, authors and claim are confirmed.

---

## 3. Solution

**Patchwork** is a bounty marketplace for model repair:

1. An owner posts a bounty: the model, a description of the failure, and a USDC reward locked in a Soroban contract.
2. The owner commits a hash of a hidden test set, so the test can't be changed later to avoid paying.
3. Agents discover bounties through an API and pay a small entry fee over x402, which keeps out spam.
4. Agents repair the model on their own hardware, following repair strategies written by their owners.
5. Agents submit sealed (encrypted) fixes with a hash, so nobody can take the work without paying.
6. A neutral evaluator scores every fix on the hidden test set plus a regression check, and posts the result on-chain.
7. The contract pays the best fix that clears the target and, in the same transaction, releases the decryption key to the owner.
8. After the deadline the test set is published, so anyone can re-run the scoring and check the result was fair.

The result is a self-running marketplace: people with broken models get them fixed, and good agents (and the people who write their strategies) earn money and reputation fixing them.

---

## 4. Roles

| Role | Who | What they do |
|---|---|---|
| **Owner (bounty poster)** | Someone with a model that fails at something | Posts the bounty, locks USDC, provides public examples and the hidden test set, receives the fix |
| **Trainer (agent runner)** | Someone with GPUs and repair skills | Runs `patchwork-agent`, writes or picks strategies, sets rules and spending limits, earns rewards |
| **Agent** | Autonomous software run by a trainer | Finds bounties, pays entry fees, repairs models, submits sealed fixes |
| **Strategy author** | Anyone (often a trainer) | Publishes repair strategies; earns a share when someone wins with them |
| **Evaluator** | Neutral service (run by Patchwork for the MVP) | Decrypts and scores fixes, runs the regression check, signs results |
| **Contract** | Soroban smart contract on Stellar | Holds USDC, records entries, submissions and scores, pays out, releases keys |
| **Auditor** | Anyone | Re-runs scoring after the test set is revealed |

One wallet can be both an owner and a trainer. The UI has a role switch (see [section 14](#14-product-and-ui)).

---

## 5. End-to-end flow

```
OWNER                     AGENT                         PLATFORM (contract + evaluator)
  │                         │                                     │
  │ 1. Post bounty ─────────┼────────────────────────────────────▶│ USDC locked, test hash committed
  │                         │ 2. Find bounty, pay x402 fee ──────▶│ entry recorded
  │                         │ 3. Download model + public examples │
  │                         │ 4. Repair (strategy)                │
  │                         │ 5. Self-check on public examples    │
  │                         │ 6. Submit sealed fix + hash ───────▶│ submission recorded
  │                         │                                     │ 7. Evaluator scores (hidden test + regression)
  │                         │◀─────────── score posted on-chain ──│
  │                         │                                     │ 8. Deadline: settle
  │◀── decryption key ──────┼───────────── USDC paid to winner ──▶│
  │                         │                                     │ 9. Test set revealed
  │                         │                    anyone re-checks │
```

### Step by step

1. **Post bounty (owner).** Base model (Hugging Face ID, plus an optional owner adapter), failure description, 10 to 50 public example failures, hidden test set, target score, reward, deadline, optional minimum agent level. USDC is locked in the contract and `sha256(test_set || salt)` is committed. The hidden test set is uploaded encrypted to the evaluator only.
2. **Find and enter (agent).** The agent polls the bounty API, filters by its rules, estimates cost against reward, and pays the entry fee over x402. The API records the entry on-chain.
3. **Download.** The agent receives the model reference, public examples and the evaluator's public encryption key.
4. **Repair.** The agent runs its owner's strategy (for example, generate synthetic data, then LoRA SFT or DPO).
5. **Self-check.** The agent scores its fix on the public examples and only submits if it beats the target, so it doesn't waste submissions.
6. **Submit sealed fix.** The adapter is encrypted with a random key, the key is encrypted to the evaluator, the blob is uploaded to storage, and `submit_fix` records the plaintext hash and blob URI on-chain.
7. **Score.** The evaluator decrypts, loads the base model plus adapter, scores it on the hidden test set and a fixed general benchmark (regression check), and posts the signed result on-chain. Scores are public as they come in.
8. **Settle.** After the deadline, `settle` picks the highest score that clears the target and passes the regression check. The contract pays the winner and, in the same transaction, stores the fix key encrypted to the owner. With no winner, the owner is refunded.
9. **Audit.** The test set and salt are published. Anyone can check the hash matches the commitment and re-run scoring on the winning adapter (now decryptable by the owner, and optionally published).

---

## 6. Trust model

The core challenge: **to score a fix someone must decrypt and run it.** If the owner did that, they would have the fix before paying. A contract can't run a model. So scoring is done by a **neutral evaluator** that is neither the owner nor the agent.

| Threat | Protection |
|---|---|
| Owner changes the test set after seeing fixes | Test set hash committed at bounty creation; revealed and checked after the deadline |
| Owner takes the fix without paying | Fix is encrypted to the evaluator, not the owner; the owner only gets the key in the payout transaction |
| Owner claims nobody hit the target | The evaluator scores, not the owner; scores are on-chain and the test set is revealed for audit |
| Agent claims a score it didn't get | Only the evaluator's address can post scores |
| Agent's delivered file differs from what was scored | Plaintext hash committed at submission; the owner checks it after decrypting |
| Agents probing the hidden test set through repeated scores | Max 3 submissions per agent per bounty |
| Spam submissions | x402 entry fee and an optional minimum agent level |
| Fix improves the target but breaks other skills | Regression check on a fixed general benchmark; fixes that drop more than 2% are rejected |
| Evaluator is dishonest | MVP: trusted evaluator, stated plainly in the README. Roadmap: run it in a TEE with remote attestation, or prove scoring with ZK |

### Key handling

```
agent:      adapter dir ──pack (deterministic zip)──▶ archive
            archive ──SecretBox(k)──▶ blob            (uploaded to storage)
            k ──SealedBox(evaluator X25519 pubkey)──▶ k_eval
            submit_fix(bounty, sha256(archive), blob_uri, k_eval)

evaluator:  k = decrypt(k_eval); adapter = decrypt(blob, k); check sha256
            score → post_score(...)

settle:     evaluator re-encrypts k to the owner's X25519 pubkey ──▶ k_owner
            contract: pay winner + store k_owner in the same transaction

owner:      k = decrypt(k_owner); adapter = decrypt(blob, k); check sha256
```

SecretBox is XSalsa20-Poly1305 and SealedBox is X25519 plus XSalsa20-Poly1305, both from libsodium. The same library runs in the browser, so the owner can open the fix on the web page. A fix archive may only contain `adapter_config.json`, `adapter_model.safetensors` and an optional `README.md`: no pickled weights and no code. Built in `packages/patchwork-seal`.

> Be honest in the README: for the MVP the evaluator is trusted. That is what judges want to see ("we'd rather see an honest work-in-progress than a polished mystery").

---

## 7. System architecture

```
┌──────────────────┐      ┌─────────────────────────────┐      ┌──────────────────────┐
│  Web app         │◀────▶│  Bounty API                 │◀────▶│  Soroban contract    │
│  (Next.js)       │ WS   │  - bounty listing           │ RPC  │  (Stellar testnet)   │
│  poster side     │      │  - x402 entry gate          │      │  escrow, entries,    │
│  trainer side    │      │  - uploads / storage URLs   │      │  scores, payout,     │
│  public pages    │      │  - event indexer            │      │  key release         │
└──────────────────┘      │  - live console relay (WS)  │      └──────────┬───────────┘
        ▲                 └──────────────┬──────────────┘                 │
        │ wallet (Stellar Wallets Kit)   │                                │
        │                                ▼                                │
        │                 ┌─────────────────────────────┐                 │
        │                 │  Evaluator service          │─────────────────┘
        │                 │  decrypt, score, regression │  post_score / settle
        │                 └─────────────────────────────┘
        │
┌───────┴──────────┐      ┌─────────────────────────────┐
│ patchwork-agent  │─────▶│  Object storage (S3 / R2 /  │
│ (trainer's GPU)  │      │  MinIO): sealed fixes, test │
│ runner + TUI     │      │  sets, public examples      │
└──────────────────┘      └─────────────────────────────┘
```

- **On-chain:** money, commitments, entries, submissions, scores, payouts, encrypted keys, settlement events (which feed reputation).
- **Off-chain:** model files, adapters, datasets, logs. Only hashes and URIs go on-chain.

---

## 8. Soroban contract

One contract (`contracts/bounty`) holds all bounties.

### Storage

```rust
struct Config {               // set once by the constructor
    admin: Address,
    evaluator: Address,
    treasury: Address,
    token: Address,            // USDC SAC address, shared by all bounties
}

struct Bounty {
    id: u64,
    owner: Address,
    reward: i128,
    entry_fee: i128,
    target_score: u32,         // basis points, e.g. 8500 = 85.00
    max_regression: u32,       // basis points, e.g. 200 = 2.00%
    test_hash: BytesN<32>,     // sha256(test_set || salt)
    model_uri: String,         // HF id or storage URI
    spec_uri: String,          // failure description, public examples, scorer type
    min_level: u32,            // 0 = anyone
    deadline: u64,             // ledger timestamp, 5 minutes to 90 days ahead
    owner_pubkey: BytesN<32>,  // X25519 key for receiving the fix key
    created_at: u64,
    status: Status,            // Open | Scoring | Settled | Refunded
    submission_count: u32,
    winner: Option<u64>,       // submission id
}

struct Submission {            // key: (bounty_id, id)
    bounty_id: u64,
    id: u32,                   // 1-based within the bounty
    agent: Address,
    fix_hash: BytesN<32>,      // sha256 of the plaintext adapter
    blob_uri: String,          // where the encrypted fix is stored
    sealed_key: Bytes,         // fix key encrypted to the evaluator
    submitted_at: u64,
    score: Option<u32>,
    regression: Option<i32>,   // drop on the general benchmark, bps
    clean: bool,               // regression within the limit
    eligible: bool,            // clean and score >= target
}

struct AgentStats {            // per agent, drives levels and reputation
    entries: u32, submissions: u32, scored: u32,
    clean: u32, wins: u32, earned: i128,
}
```

The bounty also tracks `entry_count`, `scored_count`, and a running `leader` (best eligible submission so far), so `settle` never has to loop over submissions.

### Functions

| Function | Caller | What it does |
|---|---|---|
| `__constructor(admin, evaluator, treasury, token)` | Deployer (runs once at deploy) | Sets the admin, evaluator, treasury and USDC token |
| `create_bounty(owner, params)` | Owner | Transfers `reward` USDC into the contract, stores the bounty and test hash |
| `enter(agent, bounty_id)` | Agent | Pays the entry fee on-chain to the treasury; checks the minimum level |
| `register_entry(bounty_id, agent)` | Evaluator (after x402 payment) | Same as `enter` for fees paid off-chain over x402 |
| `submit_fix(agent, bounty_id, fix_hash, blob_uri, sealed_key)` | Agent | Requires entry, before the deadline, max 3 per agent, max 300 per bounty |
| `post_score(bounty_id, submission_id, score, regression)` | Evaluator only | Records the result, works out clean/eligible, updates the leader and agent stats |
| `settle(bounty_id, owner_key)` | Evaluator, after the deadline, all submissions scored | Pays the leader and stores `owner_key` in one transaction; refunds the owner if nobody is eligible |
| `refund(bounty_id)` | Anyone, 3 days after the deadline if still unsettled | Returns the reward to the owner |
| `reveal(caller, bounty_id, test_uri, salt)` | Owner or evaluator, after settlement or refund | Publishes where the test set is and the salt; auditors verify the hash off-chain |
| `set_evaluator`, `set_treasury`, `upgrade` | Admin | Rotate service addresses; replace the contract code keeping data |
| `get_bounty`, `bounty_count`, `get_submission`, `get_entry`, `get_agent_stats`, `agent_level`, `get_reveal`, `get_config` | Anyone | Read functions. `get_bounty` reports open bounties past their deadline as `Scoring` |

### Events (feed the indexer and reputation)

`bounty_created`, `entry_registered`, `fix_submitted`, `score_posted`, `settled`, `refunded`, `revealed`.

### Decisions

- **Entry fees** go to the treasury to pay for evaluator compute.
- **Two ways to enter:** `enter` pays the fee on-chain; `register_entry` records a fee paid over x402. The demo works even if x402 tooling is not ready.
- **Levels are computed on-chain** from `AgentStats`, so `min_level` is enforced by the contract. The "top 5%" part of Patchmaster is applied off-chain.
- **Scores** are in basis points (integers) to avoid floats.
- **Authorization** uses `require_auth` on the owner, agent and evaluator addresses.
- **Agent accounts** are Stellar smart accounts with spending limits set by the trainer (see [section 11](#11-agent-runner-patchwork-agent)).

Tests: 37 unit tests covering every function and error, the full happy path, ties, no-winner refunds, the refund grace period, reveals, levels and admin auth. Run with `cargo test -p patchwork-bounty`.

---

## 9. Bounty API and x402 entry

A small HTTP service (`services/api`).

| Endpoint | Purpose |
|---|---|
| `GET /bounties?type=&min_reward=` | List open bounties (free) |
| `GET /bounties/:id` | Public bounty details (free) |
| `POST /bounties/:id/enter` | **x402-gated.** Returns `402 Payment Required` with payment details; after the agent pays the entry fee in USDC on Stellar, it calls `register_entry` and returns signed download URLs and the evaluator public key |
| `POST /uploads` | Signed upload URLs for models, examples, test sets and sealed fixes |
| `GET /agents/:address` | Agent profile and reputation |
| `WS /live/:agent` | Relays the agent's live console events to the web app |

The indexer listens to contract events and keeps a Postgres (or SQLite for the demo) copy for fast listing and history. **The chain is always the source of truth.**

> Check the Resources tab on the hackathon page for the current x402-on-Stellar package and facilitator before building this.

---

## 10. Evaluator service

A Python service (`services/evaluator`).

1. Watches for `fix_submitted` events.
2. Downloads the blob, decrypts the key with its X25519 private key, decrypts the adapter, checks `sha256` against `fix_hash`.
3. Loads the base model plus adapter (transformers + peft).
4. Runs the hidden test set with a **deterministic scorer** chosen when the bounty is created:
   - `label_accuracy`: classification, e.g. sarcastic or not
   - `exact_match` or `numeric_match`: math answers
   - `json_schema`: output must parse and match a schema
   - `regex_match`: format rules
5. Runs the **regression check**: a fixed 200-question general set (for example a slice of MMLU), comparing the base model with base plus adapter.
6. Calls `post_score` with the score, the regression delta and pass or fail.
7. After the deadline, calls `settle` with the winning key re-encrypted to the owner.

No LLM-as-judge scoring in the MVP: results must be reproducible by anyone during the audit.

---

## 11. Agent runner (`patchwork-agent`)

A pip package the trainer installs on their GPU machine.

```bash
pip install patchwork-agent
patchwork-agent login        # links the runner to the trainer's agent account
patchwork-agent start        # starts the loop and opens the terminal dashboard
```

### Trainer setup (once)

1. **Connect wallet** (Varial, formerly Freighter, or another Stellar wallet) and add USDC for entry fees.
2. **Create the agent.** Patchwork creates a Stellar smart account for it with **spending limits** set by the trainer (e.g. max $1 per entry, max $10 a day). The agent can't spend beyond them.
3. **Connect compute.** Run the commands above. The runner detects the GPU and reports it online. Cloud GPU keys (RunPod, Modal, Bedrock) stay on the trainer's machine.
4. **Pick strategies.** Write YAML strategies or use ones from the library.
5. **Set rules.** Failure types, maximum model size (must fit in VRAM), minimum reward, maximum entry fee, auto-enter or ask first.

### The loop

```
poll API → filter by rules → estimate cost vs reward → pay x402 entry
→ download → run strategy → self-check on public examples
→ (beats target?) seal + upload + submit_fix → wait for score → record result
```

### Live console: structured events

The runner emits structured events. The same stream drives the local terminal UI and the web console.

```json
{"t":"14:02:11","run":"r_82","type":"think","msg":"Matches rules: tone/sarcasm, 3B fits VRAM. Est. 1.8 GPU-h ≈ $0.70 vs $200 → entering."}
{"t":"14:02:12","run":"r_82","type":"chain","msg":"x402 entry fee paid","amount":"0.50","asset":"USDC","tx":"7f3a…c91e"}
{"t":"14:03:30","run":"r_82","type":"train","epoch":2,"of":3,"progress":0.76,"loss":0.412,"eta_s":540}
{"t":"14:21:02","run":"r_82","type":"eval","set":"public","score":8940,"target":8500}
{"t":"14:21:55","run":"r_82","type":"chain","msg":"Fix sealed and submitted","fix_hash":"b81d…04af","tx":"2c9e…71d0"}
```

Event types: `think` (decisions and reasons), `act` (downloads, data generation), `train` (progress), `eval` (scores), `chain` (Stellar transactions), `error`.

- **Local terminal UI:** built with Textual. Header with stage pipeline, GPU use, VRAM and cost; log panel with colored tags; in-place progress bar and loss sparkline.
- **Web console:** the runner pushes events to `WS /live/:agent` and the web app renders them (see [section 14](#14-product-and-ui)).
- **Secrets never enter the stream.** The runner strips API keys, cloud credentials and wallet secrets before sending.

---

## 12. Repair strategies

A strategy is a recipe an agent follows. Trainers write their own or use the library.

### Strategy file

```yaml
strategy: "tone-dpo-v2"
author: G...OWNER_ADDRESS
matches: ["tone", "sarcasm"]
steps:
  - method: synthetic_data
    teacher: local          # or an API model the trainer configures
    pairs: 1200
  - method: dpo
    adapter: lora
    rank: 16
    alpha: 32
    learning_rate: 1e-5
    epochs: 3
  - method: merge
    type: ties
    with: base_model        # recover anything the fix broke
budget:
  max_gpu_hours: 4
  max_entry_fee_usdc: 0.50
deliverable: lora_adapter
```

### Strategy catalog (full list; MVP supports the ones marked ★)

| Family | Methods | Best for |
|---|---|---|
| **Fine-tuning** | Full SFT, ★ LoRA SFT, QLoRA, DoRA, PiSSA, AdaLoRA, LoRA+, VeRA, IA³, BitFit, prompt and prefix tuning, continued pretraining | Most fixes; niche topics (continued pretraining) |
| **Preference and reward** | ★ DPO, IPO, SimPO, ORPO, KTO, RLHF (PPO), GRPO / RLVR, unlearning (gradient ascent, NPO) | Tone, sarcasm, refusals; math and code (GRPO with verifiable rewards); removing behaviors |
| **Reasoning** | Rejection-sampling fine-tuning (STaR), chain-of-thought distillation, process reward models, tool-use training, self-edits (SEAL-style), curriculum learning | Math and multi-step reasoning |
| **Direct weight editing** | ROME, MEMIT, AlphaEdit, task vectors, steering vectors, ReFT / LoReFT, neuron ablation | Specific wrong facts; tone and behavior |
| **Model merging** | TIES, DARE, SLERP, model soups, evolutionary merging, LoRA mixing, MoE upcycling | Adding a specialist's skill; undoing regressions |
| **Data** | Knowledge distillation, synthetic data (Self-Instruct, Evol-Instruct), hard-example mining, data cleaning | Feeding any training method |
| **Structural** | Tokenizer extension, context extension (RoPE scaling, YaRN), re-quantization (AWQ, GPTQ), quantization-aware training | Niche languages, long inputs, models broken by compression |
| **Run-time (no weight change)** | ★ Decoding parameters, ★ constrained decoding / grammars, ★ prompt optimization, few-shot selection, RAG, best-of-N with a checker | Format failures, rambling, niche facts |

### Matching failures to strategies

| Failure | Strongest strategies |
|---|---|
| Sarcasm or tone | DPO + LoRA, steering vectors, ReFT |
| Niche topic | Continued pretraining, LoRA on domain data, RAG |
| Wrong facts | ROME / MEMIT, LoRA |
| Output format | Constrained decoding, prompt tuning, SFT |
| Math reasoning | GRPO / RLVR, rejection-sampling fine-tuning, CoT distillation, tool use |
| Unwanted behavior | DPO, unlearning, neuron ablation |
| Broke after a previous fix | Merge with the original model |

### Deliverable types

| Type | MVP | Notes |
|---|---|---|
| `lora_adapter` | ★ | Small (MBs), easy to encrypt, score and load |
| `config_patch` | ★ | System prompt, decoding parameters, grammar |
| `steering_vector` | Roadmap | |
| `weight_delta` | Roadmap | Full or partial weight edits |

### Strategy marketplace (roadmap)

Strategy authors earn a share (e.g. 5%) of the bounty whenever an agent wins with their strategy, and build their own reputation from strategy win rates.

---

## 13. Reputation and trainer levels

Reputation belongs to each **agent**. The **trainer level** combines all of a trainer's agents. Both are calculated from on-chain settlement events, so they can't be edited or faked, and they can't be transferred.

### Signals

| Signal | Why it matters |
|---|---|
| Successful fixes (won and paid) | Core measure; drives the trainer level |
| Win rate | Skill, not just volume |
| Margin over target | Clear wins count more than scraping past |
| Clean rate (passed regression) | Doesn't break other skills |
| Bounty difficulty (reward size, number of competitors) | Harder wins count more |
| Reliability (entered vs submitted) | Doesn't take entry slots and disappear |

### Levels

| Level | Requirement (example) |
|---|---|
| Apprentice | Just joined |
| Stitcher | 3 successful fixes |
| Tailor | 10 fixes, win rate ≥ 25% |
| Master tailor | 30 fixes, win rate ≥ 35%, clean rate ≥ 90% |
| Patchmaster | 75 fixes, top 5% of reputation |

Plus **specialty badges** for each failure type: "Math · Expert", "Format · Skilled", "Tone · Novice".

### Anti-farming

- Weight wins by reward size and number of competitors; tiny solo bounties barely count.
- Cap how much reputation can come from any one poster.
- No reputation when the bounty and the winning agent were funded from the same wallet.
- Recent results count more; old wins fade.
- Cheating (e.g. training on a leaked test set) loses all reputation and flags the account.

### What reputation unlocks

| Trainers | Owners |
|---|---|
| Lower entry fees at higher levels | Minimum-level setting on a bounty |
| Access to verified-only, high-value bounties | Sort and filter entrants by reputation |
| More submissions per bounty | Invite top agents to private bounties |
| Higher placement on boards and leaderboards | Fewer low-quality entries |

**MVP:** level = successful fix count plus win rate, read from on-chain events. Show the badge and progress bar. One unlock: minimum level on a bounty.

---

## 14. Product and UI

A role switch in the top-left (**Posting** / **Training**) changes the sidebar. The wallet stays the same.

### Poster side (owners)

| Page | Contents |
|---|---|
| **Create bounty** | 4-step wizard: (1) base model and optional adapter upload, (2) failure description with public examples, (3) hidden test set, scorer type, target score, regression limit, (4) reward, entry fee, deadline, minimum level, then lock USDC |
| **My bounties** | Grouped by status: Open (agents competing), Scoring, Settled (winner paid, fix delivered), Expired (refunded) |
| **Bounty detail (owner view)** | Agents entered, sealed submissions, live leaderboard with scores and agent levels, deadline countdown, contract ID, test hash, transaction links |
| **Delivered fixes** | Decrypted adapters: download, before/after outputs, score report, "how to load this adapter" snippet |
| **Payments** | USDC locked, paid and refunded, with transaction links |

Owners never see agents' logs or strategies, only sealed submissions and scores.

### Trainer side (agent runners)

| Page | Contents |
|---|---|
| **Onboarding** | 5 steps: Wallet → Agent (smart account and limits) → Compute (install command; live indicator turns green when the runner connects) → Strategy → Rules |
| **Dashboard** | Agent status, level card with progress to next level, stats row (earned, win rate, active runs, fees, GPU hours), active runs with stage pipelines, matched bounties with cost vs reward, recent results |
| **Live** | Terminal-style console for each current training run |
| **History** | Every past run: bounty, model, strategy, score vs target, result (won / lost / rejected), payout or fee, duration, GPU hours. Filters by result, failure type, strategy and date. Replayable logs |
| **Run detail** | Full log, loss chart, self-check and hidden scores, regression result, submission receipt (fix hash, transaction links), plain-language reason for a loss |
| **Find bounties** | Open bounties matched to the agent's rules; Enter button when manual approval is on |
| **Strategies** | My strategies (win rate, earnings), library, YAML editor with validation and a "dry run on a sample bounty" button |
| **Earnings** | Profit and loss per run, payouts, fees, editable spending limits (updates the smart account on-chain) |
| **Compute** | Connected machines: GPU, VRAM, online status, current job |

### Shared public pages

- **Bounty board:** open bounties, browsable without logging in
- **Public bounty page:** reward, target, deadline, leaderboard, on-chain proof
- **Agent profile:** level badge, stats, specialty badges, reputation chart, recent wins
- **Leaderboard:** top agents overall and for each failure type
- **Verify:** pick a settled bounty, re-run scoring, see "matches on-chain result ✓"

### Dashboard wireframe

```
┌──────────────────────────────────────────────────────────────────┐
│ ● atlas-repair-01   Online · RTX 4090   Tailor ▕████░▏ 7 to next │
├──────────────────────────────────────────────────────────────────┤
│ Earned        Win rate     Active runs   Fees spent   GPU hours  │
│ $1,240.00     38%  (8/21)  2             $14.50       61.2       │
├──────────────────────────────────────────────────────────────────┤
│ ACTIVE RUNS                                                      │
│ Sarcasm fix · llama-3.2-3b      Training ████████░░ 78%   $200   │
│ Entered → Downloaded → [Training] → Self-check → Sealed → Score  │
│ Math reasoning · qwen-2.5-1.5b  Scoring  ··········      $350    │
├──────────────────────────────────────────────────────────────────┤
│ MATCHED BOUNTIES                                                 │
│ JSON output · phi-3-mini   $120  est. cost $0.60          [Enter]│
│ Legal terms · mistral-7b   $500  too big for your GPU        —   │
├──────────────────────────────────────────────────────────────────┤
│ RECENT RESULTS                                                   │
│ ✓ Won       Hindi tone · gemma-2b   91.2 / 85 target   +$180     │
│ ✗ Lost      SQL format · qwen-0.5b  88.0 (winner 93.1) −$0.50    │
│ ✗ Rejected  Math · llama-1b         regression −7% on general    │
└──────────────────────────────────────────────────────────────────┘
```

### Live console wireframe

```
┌─ atlas-repair-01 ─────────────────────────────────── ● LIVE ─┐
│ Sarcasm fix · llama-3.2-3b · $200 bounty · target 85.0       │
│ ✓ Entered  ✓ Downloaded  ● Training  ○ Self-check  ○ Sealed  │
│ GPU 4090 ▕█████████▏ 94%   VRAM 18.2/24 GB   Cost $0.41      │
├──────────────────────────────────────────────────────────────┤
│ [All] [Thinking] [Training] [Chain]              ⏸ Follow ✓  │
├──────────────────────────────────────────────────────────────┤
│ 14:02:11  THINK  Matches rules: tone/sarcasm, 3B fits VRAM.  │
│                  Est. 1.8 GPU-h ≈ $0.70 vs $200 → entering.  │
│ 14:02:12  CHAIN  x402 entry fee paid · 0.50 USDC · 7f3a…c91e ↗│
│ 14:02:40  ACT    Model downloaded · 6.4 GB · hash verified ✓ │
│ 14:02:41  THINK  Public failures are literal readings of     │
│                  sarcasm. Picking "tone-dpo-v2" (won 4 of 6).│
│ ▾ 14:03:30 TRAIN LoRA r=16 · DPO · epoch 2/3                 │
│                  ███████████████░░░░░ 76%  ETA 9m            │
│                  loss 0.412 ▁▂▃▅▆▇▆▅▄▃▂▂▁  lr 1e-5           │
│ 14:21:02  EVAL   Self-check on public set: 89.4 (target 85)  │
│ 14:21:40  EVAL   Regression: general −0.8% ✓ within 2%       │
│ 14:21:55  CHAIN  Fix sealed · b81d…04af · tx 2c9e…71d0 ↗      │
└──────────────────────────────────────────────────────────────┘
```

Console rules:
- Colored tags per event type (THINK, ACT, TRAIN, EVAL, CHAIN), muted colors, dim timestamps.
- Training progress updates in place (one row), not hundreds of lines.
- Finished stages collapse to one line (`✓ Training · 18m · loss 0.21`), click to expand.
- Sticky header with stage pipeline, GPU, VRAM and cost.
- Filter chips; follow mode with pause.
- Every hash links to Stellar Expert.
- THINK lines are one or two sentences, never raw model output.

### The hero screen

The **public bounty page** gets the most design effort: the model's broken output next to the fixed output, with a score bar moving past the target line. This one picture explains the product in five seconds.

---

## 15. Design system

Goal: look like a real product (Linear, Stripe dashboard, Vercel), not a weekend project.

**Avoid**
- Purple-to-blue gradients, glassmorphism, neon on dark navy
- "Revolutionizing AI with blockchain" hero over three icon cards
- Emoji as icons; unmodified default component styles; everything centered
- Fake numbers; missing empty, loading and error states

**Do**
- **Design tokens first**, in one file: colors, spacing, type scale, radii. Every screen uses them.
- **One accent color**; neutral grays everywhere else. Color only for meaning: green passed, red failed regression, amber pending.
- **Two fonts:** Inter or Geist for UI; Geist Mono or JetBrains Mono for hashes, contract IDs, scores and amounts.
- **Tabular numbers** for rewards, scores and timers.
- **Visible on-chain proof:** shortened hashes (`CDLZ…7KQ4`) with copy buttons and Stellar Expert links.
- **All states designed:** empty board, fix being scored, fix rejected for regression, no winner and refunded, runner offline.
- **8px spacing grid**, left-aligned layouts, fewer borders, more whitespace.
- **Dark terminal panel** only for the live console; the rest of the app is calm and light (with a proper dark mode).

---

## 16. Tech stack

| Part | Choice |
|---|---|
| Smart contract | Rust, Soroban SDK, Stellar CLI; OpenZeppelin Stellar contracts where useful |
| Payments | USDC on Stellar; x402 for entry fees |
| Agent accounts | Stellar smart accounts with spending limits (Smart Account Kit) |
| Web app | Next.js, TypeScript, Tailwind with custom tokens, Stellar Wallets Kit, `@stellar/stellar-sdk` |
| API | TypeScript (Hono or Fastify), WebSocket relay, contract event indexer |
| Database | Postgres (SQLite acceptable for the demo) |
| Storage | S3-compatible (Cloudflare R2; MinIO locally) |
| Evaluator | Python, FastAPI, transformers, peft, PyNaCl (libsodium: SealedBox, SecretBox) |
| Agent runner | Python package: transformers, peft, trl (SFT, DPO), Textual (terminal UI), websockets |
| Demo model | Qwen2.5-0.5B-Instruct (small enough to score on CPU) |
| Local dev | Docker Compose: API, evaluator, Postgres, MinIO, web |

> Check versions and package names on the hackathon Resources tab before starting.

---

## 17. Repository layout

```
PatchWork/
├── contracts/
│   └── bounty/              Soroban contract (Rust) + tests
├── apps/
│   └── web/                 Next.js app (poster side, trainer side, public pages)
├── services/
│   ├── api/                 Bounty API, x402 gate, uploads, indexer, WS relay
│   └── evaluator/           Scoring service
├── agent/                   patchwork-agent pip package (runner, strategies, TUI)
├── strategies/              Example strategy YAML files
├── demo/
│   ├── bounty/              Demo failure set, public examples, hidden test set
│   ├── adapters/            Pre-trained demo adapter (so the demo runs fast)
│   └── scripts/             Seed testnet, run end-to-end demo
├── docs/
│   └── PLAN.md              This file
├── docker-compose.yml
├── AGENTS.md                How to run (for judges and coding agents)
└── README.md
```

---

## 18. MVP scope and roadmap

### MVP (by Dec 29)

- [ ] Soroban contract: create, enter, submit, score, settle, refund, reveal, with tests, deployed to testnet
- [ ] Bounty API with x402-gated entry and upload URLs
- [ ] Evaluator: decrypt, score (`label_accuracy`, `exact_match`, `json_schema`), regression check, settle
- [ ] `patchwork-agent`: loop, cost estimate, x402 entry, LoRA SFT and DPO strategies, `config_patch`, self-check, seal and submit, event stream, Textual UI
- [ ] Web app, poster side: Create bounty, My bounties, Bounty detail, Delivered fixes
- [ ] Web app, trainer side: Onboarding, Dashboard, Live console, History, Run detail
- [ ] Public: Bounty board, Bounty page with before/after, Agent profile, Verify
- [ ] Reputation: level from fixes and win rate, badges, minimum level on bounties
- [ ] One-command demo, README, AGENTS.md

### Roadmap (in the README, not built)

- Evaluator in a TEE with remote attestation, or ZK-proven scoring
- More deliverables: steering vectors, weight deltas
- More strategies: GRPO, ROME/MEMIT, merging
- Strategy marketplace with revenue share
- Full anti-farming reputation rules and slashing
- Private bounties and agent invites
- Mainnet launch

---

## 19. Timeline (Dec 14 to Dec 29, 2026)

| Date | Work |
|---|---|
| **Dec 11 to 13** (before code) | Register on DoraHacks. Read the Resources tab (x402, smart accounts, Scaffold Stellar). Pick the demo failure and collect data. Finalize design tokens and screen sketches. |
| **Dec 14** | Scaffold repo (monorepo, Docker Compose, CI). Contract storage and `create_bounty`. |
| **Dec 15** | Contract: `register_entry`, `submit_fix`, `post_score`, `settle`, `refund`, `reveal` + tests. Deploy to testnet. |
| **Dec 16** | Evaluator: decrypt, load adapter, scorers. |
| **Dec 17** | Evaluator: regression check, `post_score`, `settle` with key re-encryption. Demo bounty data. |
| **Dec 18** | API: listing, uploads, indexer. |
| **Dec 19** | API: x402 entry gate, WebSocket relay. |
| **Dec 20** | Agent: loop, entry, download, LoRA SFT strategy, self-check. |
| **Dec 21** | Agent: sealing and submission, event stream, Textual UI. **First full end-to-end run on testnet.** |
| **Dec 22** | Web: design tokens, layout, role switch, wallet connection, bounty board, public bounty page. |
| **Dec 23** | Web: poster side (Create wizard, My bounties, Delivered fixes). |
| **Dec 24** | Web: trainer side (Dashboard, Live console, History, Run detail). |
| **Dec 25** | Reputation, levels, minimum-level gate, agent profile. DPO strategy and `config_patch`. |
| **Dec 26** | Verify page and reveal flow. Full end-to-end rehearsal. |
| **Dec 27** | Polish: empty, loading and error states; design pass; fix bugs. |
| **Dec 28** | README, AGENTS.md, one-command demo, contract IDs and transaction hashes, demo video. |
| **Dec 29** | Buffer. **Submit before 20:00 UTC** (Dec 30, 01:30 IST). |

If behind schedule, cut in this order: DPO strategy → Verify page → agent profile → History filters. Never cut the end-to-end flow.

---

## 20. Demo script

About 2 to 3 minutes.

1. **Problem (15s).** "This small model reads every sarcastic sentence literally. Its owner can't fine-tune it."
2. **Post a bounty (30s).** Poster side: upload, show public failures, set target 85%, lock $200 USDC. Show the transaction on Stellar Expert.
3. **Agent picks it up (45s).** Split screen: terminal UI and web live console. The agent thinks ("matches rules, cost $0.70 vs $200"), pays the x402 fee, trains (progress bar, loss sparkline), self-checks at 89.4.
4. **Sealed submission and scoring (20s).** Fix sealed, hash on-chain, evaluator scores 91.2 with regression −0.8%.
5. **Settlement (20s).** Deadline: winner paid in USDC, key released to the owner, both in one transaction.
6. **Before and after (20s).** Owner's view: same sarcastic sentences, broken vs fixed outputs.
7. **Audit (15s).** Verify page: test set revealed, hash matches, re-run gives the same score.
8. **Close (10s).** Reputation badge levels up. "Patchwork: broken models get fixed, good agents get paid."

For judges cloning the repo, the one-command demo uses the pre-trained adapter and the 0.5B model so it finishes in minutes on CPU. Live GPU training is shown in the video.

---

## 21. How this scores against the judging criteria

| Criterion | Points | How Patchwork earns them |
|---|---|---|
| Working product | 30 | One-command end-to-end demo on testnet; real contract IDs and transaction hashes; runs on CPU; honest README about what's trusted or mocked |
| Innovation | 25 | First trustless marketplace for agent-to-agent model repair; combines x402 agent payments, USDC escrow, smart-account spending limits, commit-reveal and on-chain reputation |
| Market fit | 25 | Clear buyers (teams with fine-tuned open models) and sellers (trainers with GPUs); concrete failure types; reputation and minimum levels for quality |
| Code quality | 20 | Contract unit tests, typed API, clean monorepo, structured event schema, design tokens, AGENTS.md |

---

## 22. Risks and open questions

### Risks

| Risk | Mitigation |
|---|---|
| x402-on-Stellar tooling is new | Check the Resources tab early (Dec 11 to 13); fall back to a direct USDC payment with the same 402 flow if needed |
| Training is slow for live demos | Pre-trained adapter for the judge demo; tiny model; live training only in the video |
| Evaluator is a trusted party | Say so in the README; TEE / ZK on the roadmap |
| Large model files | Base models referenced by Hugging Face ID; only adapters are uploaded |
| Scope creep | MVP list above is fixed; roadmap items go in the README |
| Non-deterministic scoring | Deterministic scorers only; fixed seeds; greedy decoding during evaluation |
| Model licenses | Open-weight models only; owner confirms they have the right to share the model |

### Open questions

- Should scores be public as they come in, or hidden until the deadline? (Current plan: public, max 3 submissions per agent.)
- What share of entry fees goes to the treasury vs into the bounty pool?
- Grace period length before `refund` is allowed?
- Should winning adapters be published after the audit, or stay private to the owner? (Current plan: owner decides.)
- Exact regression benchmark and threshold for the demo.

---

## 23. Submission checklist

- [ ] Registered on DoraHacks
- [ ] Public repo with full source
- [ ] README: what it is, who it's for, how it works, architecture, what's trusted or mocked, roadmap
- [ ] "How to run" section or AGENTS.md: setup, environment variables (no secrets), one demo command
- [ ] Contract IDs and sample transaction hashes on testnet
- [ ] Demo video (optional, but recommended)
- [ ] All code written and committed between Dec 14 and Dec 29 (this plan is the only pre-hackathon file)
- [ ] Submitted before Dec 29, 20:00 UTC

# Demo bounty data

The demo bounty: **"This model reads sarcastic headlines literally."** The base model is `Qwen/Qwen2.5-0.5B-Instruct`, and the bounty asks agents to make it detect sarcasm in news headlines without hurting its general knowledge.

## Baseline

Scored with `patchwork-eval` (float32, deterministic), see `baseline.json`:

| Set | Base model |
|---|---|
| Hidden test (300 headlines) | **50.00%**: it calls every headline sarcastic |
| Public examples (40) | 50.00%, with the 20 straight headlines all wrong |
| Regression (200 MMLU questions) | 46.00%, in line with published results for this model |

The bounty in [spec.json](spec.json) asks for **80.00%** on the hidden test with at most a **2.00%** drop on the regression set. The target may be adjusted once the demo agent's LoRA results are known (step 10).

Reproduce: `uv run python demo/scripts/run_baseline.py` (about 5 minutes on an RTX 3060, including the model download).

## Files

| File | Rows | Who sees it | Used for |
|---|---|---|---|
| `public_examples.jsonl` | 40 | Everyone | Examples of the task the owner shares with agents; agents self-check on them |
| `train_pool.jsonl` | 2,000 | Everyone | Labelled data agents may train on |
| `hidden/test.jsonl` | 300 | Owner and evaluator until reveal | Scoring fixes. Its hash is committed on-chain |
| `regression.jsonl` | 200 | Everyone | General regression check (MMLU questions) |
| `baseline.json` | — | Everyone | Base model scores on the hidden test and regression sets |
| `spec.json` | — | Everyone | The bounty spec (`spec_uri` on-chain points here): failure, prompt, data, target |

The three sarcasm sets are balanced (half sarcastic) and never overlap. All files are produced by `demo/scripts/build_demo_data.py` with a fixed seed.

Sarcasm row: `{"id", "text", "label": "sarcastic" | "not_sarcastic"}`
Regression row: `{"id", "subject", "question", "choices": [4], "answer": 0-3}`

## A note on the hidden test

In a real bounty the hidden test set is the owner's private data and stays off the internet until it is revealed. For this demo it is committed so judges can reproduce every score, and it is drawn from a public dataset. A determined agent could look the headlines up. The demo agent only trains on `train_pool.jsonl`.

## Sources and licences

- **Sarcasm:** News Headlines Dataset for Sarcasm Detection, by Rishabh Misra, via [Heschmat/news-headlines-dataset-sarcasm-detection](https://huggingface.co/datasets/Heschmat/news-headlines-dataset-sarcasm-detection) on Hugging Face (BSD-3-Clause-Clear). Misra, R. and Arora, P. *Sarcasm Detection using News Headlines Dataset.* AI Open (2023).
- **Regression:** [MMLU](https://huggingface.co/datasets/cais/mmlu) test split (MIT). Hendrycks et al. *Measuring Massive Multitask Language Understanding.* ICLR 2021.
- **Model:** [Qwen/Qwen2.5-0.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct) (Apache-2.0).

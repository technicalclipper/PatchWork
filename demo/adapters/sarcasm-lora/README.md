# sarcasm-lora

The LoRA adapter that won bounty #13 on testnet: Qwen2.5-0.5B-Instruct, trained
by `patchwork-agent` with `strategies/label-lora-sft.yaml` (r=16 on the
attention projections, 2 epochs on the demo training pool, 50 s on an RTX 3060
Laptop GPU).

| Set | Base model | With this adapter |
|---|---|---|
| Hidden test (300), scored by the evaluator | 50.00% | 90.00% |
| Public examples (40) | 50.00% | 95.00% |
| MMLU regression (200) | 46.00% | 46.50% |

The one-command demo (`npm run demo`) submits it with
`strategies/pretrained.yaml` instead of training, so the whole flow runs on a
CPU in minutes. Its self-check holds out the same 200 rows `lora_sft` held
out, so the estimate is still on examples the adapter never saw.

Re-check the scores yourself, on CPU or GPU:

```bash
uv run patchwork-eval --model Qwen/Qwen2.5-0.5B-Instruct --task sarcasm \
  --data demo/bounty/public_examples.jsonl --adapter demo/adapters/sarcasm-lora
```

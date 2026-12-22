# Demo

`npm run demo` runs [run.sh](run.sh): one whole bounty on testnet, on its own copy of the contract, with no GPU. See the quick start in [AGENTS.md](../AGENTS.md#quick-start-the-one-command-demo).

| Folder | What |
|---|---|
| [bounty/](bounty) | The demo failure (sarcastic headlines): spec, 40 public examples, a 2,000-row training pool, the 300-row hidden test set and 200 MMLU regression questions. Sources in [bounty/DATA.md](bounty/DATA.md) |
| [adapters/sarcasm-lora](adapters/sarcasm-lora) | The LoRA adapter that won bounty #13 (90.00% on the hidden test, base 50%). The one-command demo submits it instead of training |
| [strategies/](strategies) | `pretrained.yaml`, the demo agent's only strategy |
| [scripts/](scripts) | Data builders and the testnet scripts: contract smoke test, evaluator end to end, indexer, x402 entry, agent, and the full flow with GPU training (`testnet-agent-e2e.sh`) |

The hidden test set is in the repo so the demo can run anywhere. A real owner's test set is sealed to the evaluator in the browser and is published only at the reveal.

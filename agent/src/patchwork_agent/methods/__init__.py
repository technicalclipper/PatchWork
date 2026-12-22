"""Training methods a strategy step can name.

Each method module provides:

- `DELIVERABLE`: the kind of fix it makes (lora_adapter or config_patch)
- `settings(params)`: checked parameters with defaults
- `vram_gb(params_b)` and `estimate_seconds(params_b, n_examples, params)`
- `train(model_id, task, rows, out_dir, params, events, device)`, which
  writes the fix to `out_dir` and returns a `TrainResult`
- optionally `NEEDS_GPU = False` when it runs on a CPU
"""

from __future__ import annotations

from types import ModuleType

from . import dpo, lora_sft, pretrained, prompt_search

METHODS: dict[str, ModuleType] = {
    "lora_sft": lora_sft,
    "dpo": dpo,
    "prompt_search": prompt_search,
    "pretrained": pretrained,
}


def get_method(name: str) -> ModuleType:
    try:
        return METHODS[name]
    except KeyError:
        raise ValueError(f"unknown method {name!r}; known: {', '.join(METHODS)}") from None

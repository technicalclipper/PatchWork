"""Creates an untrained LoRA adapter for the demo base model.

A freshly initialised LoRA changes nothing (its B matrices start at zero),
so scoring it must give exactly the base model's scores. That makes it a
good end-to-end check of sealing, opening, loading and scoring.

Usage: uv run python demo/scripts/make_test_adapter.py [--out .data/test-adapter]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from peft import LoraConfig, get_peft_model
from transformers import AutoModelForCausalLM

MODEL = "Qwen/Qwen2.5-0.5B-Instruct"


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--out", type=Path, default=Path(".data/test-adapter"))
    args = p.parse_args()

    model = AutoModelForCausalLM.from_pretrained(MODEL)
    config = LoraConfig(r=8, lora_alpha=16, target_modules=["q_proj", "v_proj"], task_type="CAUSAL_LM")
    peft_model = get_peft_model(model, config)
    peft_model.save_pretrained(args.out, safe_serialization=True)
    print(f"saved untrained LoRA adapter to {args.out}")
    for f in sorted(args.out.iterdir()):
        print(f"  {f.name}  {f.stat().st_size:,} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())

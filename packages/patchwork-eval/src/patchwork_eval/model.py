"""Loads a base model and, optionally, a LoRA adapter on top of it."""

from __future__ import annotations

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer


def pick_device(device: str | None = None) -> str:
    if device:
        return device
    return "cuda" if torch.cuda.is_available() and torch.cuda.device_count() > 0 else "cpu"


def load(
    model_id: str,
    adapter: str | None = None,
    device: str | None = None,
    dtype: torch.dtype = torch.float32,
):
    """Returns (model, tokenizer) ready for scoring.

    float32 by default so scores match across CPU and GPU machines; anyone
    re-running an audit should get the same number.
    """
    device = pick_device(device)
    torch.manual_seed(0)

    tokenizer = AutoTokenizer.from_pretrained(model_id)
    tokenizer.padding_side = "left"
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    # No kernels from the Hub: they are remote code and could change scores.
    model = AutoModelForCausalLM.from_pretrained(model_id, dtype=dtype, use_kernels=False)
    if adapter:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, adapter)
    model.to(device).eval()
    return model, tokenizer

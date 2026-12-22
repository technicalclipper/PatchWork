"""What this machine can train: GPU, memory, and model sizes."""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache


@dataclass(frozen=True)
class Gpu:
    name: str
    vram_gb: float

    @property
    def label(self) -> str:
        return f"{self.name} ({self.vram_gb:.0f} GB)"


def detect_gpu() -> Gpu | None:
    try:
        import torch
    except ImportError:
        return None
    # is_available() can say yes with every device hidden (CUDA_VISIBLE_DEVICES="").
    try:
        if not torch.cuda.is_available() or torch.cuda.device_count() == 0:
            return None
        props = torch.cuda.get_device_properties(0)
    except (AssertionError, RuntimeError):
        return None
    return Gpu(props.name, props.total_memory / 1024**3)


def lora_vram_gb(params_b: float) -> float:
    """Rough memory to LoRA-train a model in float32: weights x 1.25 plus 1 GB."""
    return params_b * 4 * 1.25 + 1.0


@lru_cache(maxsize=64)
def model_params_b(model_id: str) -> float | None:
    """Parameter count in billions, from the Hub's metadata or else the model's name."""
    try:
        from huggingface_hub import model_info

        info = model_info(model_id)
        if info.safetensors and info.safetensors.total:
            return info.safetensors.total / 1e9
    except Exception:
        pass
    m = re.search(r"(\d+(?:\.\d+)?)\s*[bB]\b", model_id.replace("-", " ").replace("_", " "))
    return float(m.group(1)) if m else None


def hf_model_id(model_uri: str) -> str:
    """`hf://Qwen/Qwen2.5-0.5B-Instruct` → `Qwen/Qwen2.5-0.5B-Instruct`."""
    return model_uri[len("hf://") :] if model_uri.startswith("hf://") else model_uri

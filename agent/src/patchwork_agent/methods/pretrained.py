"""A fix trained earlier: copies a LoRA adapter directory instead of training.

For the one-command demo, which has to run on a laptop CPU in minutes. The
held-out rows are the ones `lora_sft` holds out with the same seed and size,
so when the adapter was trained by `lora_sft` with those settings, the
self-check still scores it on rows it never saw. Needs no GPU: only the
self-check runs the model.
"""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from typing import Any

from ..events import Events
from .lora_sft import TrainResult, split

DELIVERABLE = "lora_adapter"
#: Inference only, so a CPU will do.
NEEDS_GPU = False
FILES = ("adapter_config.json", "adapter_model.safetensors")
DEFAULTS: dict[str, Any] = {"path": None, "holdout": 200, "seed": 0}
#: The self-check on a CPU, per billion parameters. Qwen2.5-0.5B took about 9
#: minutes on a 16-thread laptop CPU shared with the evaluator.
SECONDS_PER_BPARAM = 1200.0
ROOT = Path(__file__).resolve().parents[4]


def settings(params: dict[str, Any]) -> dict[str, Any]:
    unknown = set(params) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"pretrained: unknown parameters {sorted(unknown)}")
    out = {**DEFAULTS, **params}
    if not out["path"]:
        raise ValueError("pretrained: needs `path`, the adapter directory")
    out["path"] = str(out["path"])
    out["holdout"], out["seed"] = int(out["holdout"]), int(out["seed"])
    return out


def vram_gb(params_b: float) -> float:
    return 0.0


def estimate_seconds(params_b: float, n_examples: int, params: dict[str, Any]) -> float:
    return params_b * SECONDS_PER_BPARAM


def adapter_dir(path: str) -> Path:
    """The path as given, else relative to the repository."""
    p = Path(path)
    return p if p.is_absolute() or p.exists() else ROOT / p


def train(
    model_id: str,
    task,
    rows: list[dict],
    out_dir: str | Path,
    params: dict[str, Any],
    events: Events,
    device: str | None = None,
) -> TrainResult:
    s = settings(params)
    started = time.time()
    src = adapter_dir(s["path"])
    missing = [f for f in FILES if not (src / f).is_file()]
    if missing:
        raise FileNotFoundError(f"{src} has no {', '.join(missing)}")
    base = json.loads((src / "adapter_config.json").read_text()).get("base_model_name_or_path")
    if base and base != model_id:
        raise ValueError(f"the adapter in {src} is for {base}, this bounty's model is {model_id}")
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in FILES:
        shutil.copyfile(src / f, out_dir / f)
    train_rows, heldout = split(rows, s["holdout"], s["seed"])
    size = (out_dir / "adapter_model.safetensors").stat().st_size / 1e6
    events.act(f"Using the pre-trained adapter {src.name} ({size:.1f} MB), no training. {len(heldout)} rows held out for the self-check")
    return TrainResult(out_dir, heldout, len(train_rows), 0, float("nan"), time.time() - started)

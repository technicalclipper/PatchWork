"""LoRA supervised fine-tuning on labelled examples.

Each example becomes the bounty's own prompt (the scorer's chat template)
followed by the correct answer. Loss is taken only on the answer tokens, so
the adapter learns which answer to give, not to rewrite prompts. The prompt
is exactly what the evaluator scores, which keeps training and scoring in
step.

Rows are left-padded so every answer sits at the end of its sequence; the
model then only computes logits for the last few positions instead of the
whole prompt (the 152k-token vocabulary makes full logits expensive).
"""

from __future__ import annotations

import math
import random
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch

from ..events import Events, Throttle

DEFAULTS: dict[str, Any] = {
    "rank": 16,
    "alpha": 32,
    "dropout": 0.05,
    "target_modules": ["q_proj", "k_proj", "v_proj", "o_proj"],
    "learning_rate": 2e-4,
    "weight_decay": 0.0,
    "warmup": 0.05,
    "epochs": 2,
    "batch_size": 16,
    "holdout": 200,
    "max_examples": None,
    "seed": 0,
}

#: What this method produces.
DELIVERABLE = "lora_adapter"

#: Seconds per (billion parameters x training example x epoch). Measured on an
#: RTX 3060 Laptop GPU: Qwen2.5-0.5B, 1,800 examples x 2 epochs trained in 45s.
#: Used for cost estimates only.
SECONDS_PER_BPARAM_EXAMPLE = 0.025
#: Loading the model, saving and the self-check, per billion parameters.
OVERHEAD_SECONDS_PER_BPARAM = 120.0


def settings(params: dict[str, Any]) -> dict[str, Any]:
    unknown = set(params) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"lora_sft: unknown parameters {sorted(unknown)}")
    out = {**DEFAULTS, **params}
    # YAML 1.1 reads "2e-4" as a string.
    for key in ("learning_rate", "weight_decay", "warmup", "dropout"):
        out[key] = float(out[key])
    for key in ("rank", "alpha", "epochs", "batch_size", "holdout", "seed"):
        out[key] = int(out[key])
    if out["max_examples"] is not None:
        out["max_examples"] = int(out["max_examples"])
    if out["epochs"] < 1 or out["batch_size"] < 1 or out["rank"] < 1:
        raise ValueError("lora_sft: epochs, batch_size and rank must be at least 1")
    return out


def vram_gb(params_b: float) -> float:
    from ..hardware import lora_vram_gb

    return lora_vram_gb(params_b)


def estimate_seconds(params_b: float, n_examples: int, params: dict[str, Any]) -> float:
    s = settings(params)
    n = n_examples - s["holdout"]
    if s["max_examples"] is not None:
        n = min(n, s["max_examples"])
    return params_b * (SECONDS_PER_BPARAM_EXAMPLE * max(n, 0) * s["epochs"] + OVERHEAD_SECONDS_PER_BPARAM)


def split(rows: list[dict], holdout: int, seed: int) -> tuple[list[dict], list[dict]]:
    """Shuffles and splits into (train, held-out). The held-out rows are for the self-check."""
    rows = list(rows)
    random.Random(seed).shuffle(rows)
    holdout = min(holdout, len(rows) // 5)
    return rows[holdout:], rows[:holdout]


def end_token_id(tokenizer) -> int:
    for token in ("<|im_end|>", "<|eot_id|>", "<|end|>"):
        tid = tokenizer.convert_tokens_to_ids(token)
        if isinstance(tid, int) and tid != tokenizer.unk_token_id and tid is not None and tid >= 0:
            return tid
    return tokenizer.eos_token_id


def encode(tokenizer, task, ex: dict, choice: int | None = None) -> tuple[list[int], int]:
    """Token ids of prompt + answer + end-of-turn, and how many are the answer.

    The answer is the correct one unless `choice` names another.
    """
    text = tokenizer.apply_chat_template(task.prompt(ex), tokenize=False, add_generation_prompt=True)
    prompt_ids = tokenizer(text, add_special_tokens=False).input_ids
    answer = task.choices[task.gold(ex) if choice is None else choice]
    answer_ids = tokenizer(answer, add_special_tokens=False).input_ids + [end_token_id(tokenizer)]
    return prompt_ids + answer_ids, len(answer_ids)


def collate(batch: list[tuple[list[int], int]], pad_id: int, device) -> dict[str, torch.Tensor | int]:
    """Left-pads a batch. Returns input ids, mask, labels for the kept tail, and the tail length."""
    longest = max(len(ids) for ids, _ in batch)
    answer = max(n for _, n in batch)
    input_ids = torch.full((len(batch), longest), pad_id, dtype=torch.long)
    mask = torch.zeros((len(batch), longest), dtype=torch.long)
    labels = torch.full((len(batch), answer), -100, dtype=torch.long)
    for i, (ids, n) in enumerate(batch):
        input_ids[i, longest - len(ids) :] = torch.tensor(ids)
        mask[i, longest - len(ids) :] = 1
        labels[i, answer - n :] = torch.tensor(ids[-n:])
    return {
        "input_ids": input_ids.to(device),
        "attention_mask": mask.to(device),
        "labels": labels.to(device),
        "keep": answer + 1,
    }


def answer_loss(model, batch: dict) -> torch.Tensor:
    """Cross-entropy on the answer tokens only."""
    out = model(input_ids=batch["input_ids"], attention_mask=batch["attention_mask"], logits_to_keep=batch["keep"])
    logits = out.logits[:, :-1, :].float()  # position p predicts token p + 1
    return torch.nn.functional.cross_entropy(
        logits.reshape(-1, logits.size(-1)), batch["labels"].reshape(-1), ignore_index=-100
    )


@dataclass
class TrainResult:
    #: The fix: an adapter directory, or a directory holding patch.json.
    fix_dir: Path
    heldout: list[dict]
    train_examples: int
    steps: int
    final_loss: float
    seconds: float


def load_lora(model_id: str, s: dict[str, Any], device: str, events: Events):
    """The base model with fresh LoRA layers. Returns (model, tokenizer, pad id, trainable parameters)."""
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer

    events.act(f"Loading {model_id} on {device}")
    tokenizer = AutoTokenizer.from_pretrained(model_id)
    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else tokenizer.eos_token_id
    # use_kernels=False: no kernels downloaded from the Hub (remote code, and Triton-only).
    model = AutoModelForCausalLM.from_pretrained(model_id, dtype=torch.float32, use_kernels=False)
    model.config.use_cache = False
    lora = LoraConfig(
        r=s["rank"],
        lora_alpha=s["alpha"],
        lora_dropout=s["dropout"],
        target_modules=list(s["target_modules"]),
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora).to(device)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    return model, tokenizer, pad_id, trainable


def optimizer_for(model, s: dict[str, Any], total_steps: int):
    """AdamW on the LoRA weights, with linear warmup and decay."""
    warmup = max(1, int(total_steps * s["warmup"]))
    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad], lr=s["learning_rate"], weight_decay=s["weight_decay"]
    )
    schedule = torch.optim.lr_scheduler.LambdaLR(
        optimizer,
        lambda step: (step + 1) / warmup if step < warmup else max(0.0, (total_steps - step) / max(1, total_steps - warmup)),
    )
    return optimizer, schedule


def save_adapter(model, out_dir: Path, device: str, events: Events, started: float) -> float:
    """Saves the adapter, frees the GPU and reports. Returns seconds since `started`."""
    model.eval()
    out_dir.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(out_dir, safe_serialization=True)
    if device.startswith("cuda"):
        torch.cuda.empty_cache()
    seconds = time.time() - started
    events.act(f"Adapter saved ({sum(f.stat().st_size for f in out_dir.iterdir()) / 1e6:.1f} MB) after {seconds:.0f}s")
    return seconds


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
    out_dir = Path(out_dir)
    device = device or ("cuda" if torch.cuda.is_available() else "cpu")
    started = time.time()
    torch.manual_seed(s["seed"])

    train_rows, heldout = split(rows, s["holdout"], s["seed"])
    if s["max_examples"] is not None:
        train_rows = train_rows[: s["max_examples"]]
    if not train_rows:
        raise ValueError("no training examples")

    model, tokenizer, pad_id, trainable = load_lora(model_id, s, device, events)

    encoded = [encode(tokenizer, task, ex) for ex in train_rows]
    batches_per_epoch = math.ceil(len(encoded) / s["batch_size"])
    total_steps = batches_per_epoch * s["epochs"]
    events.act(
        f"LoRA r={s['rank']} on {', '.join(s['target_modules'])}: {trainable:,} trainable parameters. "
        f"{len(encoded)} examples x {s['epochs']} epochs = {total_steps} steps, {len(heldout)} held out for the self-check"
    )

    optimizer, schedule = optimizer_for(model, s, total_steps)
    use_bf16 = device.startswith("cuda") and torch.cuda.is_bf16_supported()
    rng = random.Random(s["seed"])
    throttle = Throttle(2.0)
    step = 0
    window: list[float] = []
    loss_value = float("nan")
    train_started = time.time()

    model.train()
    for epoch in range(1, s["epochs"] + 1):
        order = list(range(len(encoded)))
        rng.shuffle(order)
        for b in range(batches_per_epoch):
            batch = collate([encoded[i] for i in order[b * s["batch_size"] : (b + 1) * s["batch_size"]]], pad_id, device)
            with torch.autocast(device_type="cuda", dtype=torch.bfloat16, enabled=use_bf16):
                loss = answer_loss(model, batch)
            loss.backward()
            torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.0)
            optimizer.step()
            schedule.step()
            optimizer.zero_grad(set_to_none=True)
            step += 1
            window.append(float(loss.detach()))
            last = step == total_steps
            if throttle.ready(force=last or b == batches_per_epoch - 1):
                loss_value = sum(window) / len(window)
                window.clear()
                elapsed = time.time() - train_started
                events.emit(
                    "train",
                    epoch=epoch,
                    of=s["epochs"],
                    progress=round(step / total_steps, 4),
                    loss=round(loss_value, 4),
                    eta_s=int(elapsed / step * (total_steps - step)),
                    step=step,
                    steps=total_steps,
                )

    seconds = save_adapter(model, out_dir, device, events, started)
    del model, optimizer
    return TrainResult(out_dir, heldout, len(encoded), step, loss_value, seconds)

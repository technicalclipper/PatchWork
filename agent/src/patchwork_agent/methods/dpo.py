"""DPO (direct preference optimisation) with a LoRA adapter.

Each labelled example becomes a preference pair: the bounty's prompt, the
correct answer as "chosen" and a wrong one as "rejected". DPO raises the
chosen answer's likelihood relative to the rejected one, measured against
the unmodified model:

    loss = -log sigmoid(beta * [(log pi(chosen) - log ref(chosen))
                                - (log pi(rejected) - log ref(rejected))])

The reference model is the same model with the adapter switched off, so no
second copy is loaded. `sft_weight` adds the chosen answer's ordinary
cross-entropy (as in RPO), which keeps the answer itself likely and steadies
training on small sets.

Suits fixes about which answer to prefer: tone, sarcasm, refusals. Produces a
LoRA adapter, scored and delivered like one from lora_sft.
"""

from __future__ import annotations

import math
import random
import time
from pathlib import Path
from typing import Any

import torch

from ..events import Events, Throttle
from . import lora_sft
from .lora_sft import TrainResult, collate, encode, split

DELIVERABLE = "lora_adapter"

DEFAULTS: dict[str, Any] = {
    **lora_sft.DEFAULTS,
    "learning_rate": 1e-4,
    "batch_size": 8,
    "beta": 0.1,
    "sft_weight": 0.0,
}

#: Each step runs the pair through the model twice (with and without the
#: adapter) and backpropagates through one: roughly 3x a lora_sft step.
COST_VS_SFT = 3.0


def settings(params: dict[str, Any]) -> dict[str, Any]:
    unknown = set(params) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"dpo: unknown parameters {sorted(unknown)}")
    shared = {k: params.get(k, DEFAULTS[k]) for k in lora_sft.DEFAULTS}
    out = lora_sft.settings({k: v for k, v in shared.items() if v != lora_sft.DEFAULTS[k]})
    out["beta"] = float(params.get("beta", DEFAULTS["beta"]))
    out["sft_weight"] = float(params.get("sft_weight", DEFAULTS["sft_weight"]))
    if out["beta"] <= 0 or out["sft_weight"] < 0 or out["batch_size"] < 1:
        raise ValueError("dpo: beta must be positive, sft_weight non-negative, batch_size at least 1")
    return out


def vram_gb(params_b: float) -> float:
    return lora_sft.vram_gb(params_b)


def estimate_seconds(params_b: float, n_examples: int, params: dict[str, Any]) -> float:
    s = settings(params)
    n = n_examples - s["holdout"]
    if s["max_examples"] is not None:
        n = min(n, s["max_examples"])
    per = lora_sft.SECONDS_PER_BPARAM_EXAMPLE * COST_VS_SFT
    return params_b * (per * max(n, 0) * s["epochs"] + lora_sft.OVERHEAD_SECONDS_PER_BPARAM)


def rejected_choice(task, ex: dict, rng: random.Random) -> int:
    """A wrong answer for the example (the only one when there are two choices)."""
    gold = task.gold(ex)
    wrong = [i for i in range(len(task.choices)) if i != gold]
    return wrong[0] if len(wrong) == 1 else rng.choice(wrong)


def answer_logps(model, batch: dict) -> tuple[torch.Tensor, torch.Tensor]:
    """Per row: summed log-probability of the answer tokens, and their count."""
    out = model(input_ids=batch["input_ids"], attention_mask=batch["attention_mask"], logits_to_keep=batch["keep"])
    logits = out.logits[:, :-1, :].float()
    labels = batch["labels"]
    mask = labels != -100
    logps = torch.log_softmax(logits, dim=-1).gather(-1, labels.clamp(min=0).unsqueeze(-1)).squeeze(-1)
    return (logps * mask).sum(-1), mask.sum(-1)


def dpo_loss(
    policy_chosen: torch.Tensor,
    policy_rejected: torch.Tensor,
    ref_chosen: torch.Tensor,
    ref_rejected: torch.Tensor,
    beta: float,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Mean DPO loss and the per-pair margin (positive = prefers the chosen answer)."""
    margin = (policy_chosen - ref_chosen) - (policy_rejected - ref_rejected)
    return -torch.nn.functional.logsigmoid(beta * margin).mean(), margin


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
    rng = random.Random(s["seed"])

    train_rows, heldout = split(rows, s["holdout"], s["seed"])
    if s["max_examples"] is not None:
        train_rows = train_rows[: s["max_examples"]]
    if not train_rows:
        raise ValueError("no training examples")

    model, tokenizer, pad_id, trainable = lora_sft.load_lora(model_id, s, device, events)
    pairs = [
        (encode(tokenizer, task, ex), encode(tokenizer, task, ex, rejected_choice(task, ex, rng)))
        for ex in train_rows
    ]
    batches_per_epoch = math.ceil(len(pairs) / s["batch_size"])
    total_steps = batches_per_epoch * s["epochs"]
    events.act(
        f"DPO (beta {s['beta']:g}) with LoRA r={s['rank']} on {', '.join(s['target_modules'])}: "
        f"{trainable:,} trainable parameters. {len(pairs)} preference pairs (right answer over wrong) x "
        f"{s['epochs']} epochs = {total_steps} steps, {len(heldout)} held out for the self-check"
    )

    optimizer, schedule = lora_sft.optimizer_for(model, s, total_steps)
    use_bf16 = device.startswith("cuda") and torch.cuda.is_bf16_supported()
    throttle = Throttle(2.0)
    step = 0
    window: list[float] = []
    wins: list[float] = []
    loss_value = float("nan")
    train_started = time.time()

    model.train()
    for epoch in range(1, s["epochs"] + 1):
        order = list(range(len(pairs)))
        rng.shuffle(order)
        for b in range(batches_per_epoch):
            chunk = [pairs[i] for i in order[b * s["batch_size"] : (b + 1) * s["batch_size"]]]
            n = len(chunk)
            # Chosen rows first, then rejected, in one batch.
            batch = collate([c for c, _ in chunk] + [r for _, r in chunk], pad_id, device)
            with torch.autocast(device_type="cuda", dtype=torch.bfloat16, enabled=use_bf16):
                with torch.no_grad(), model.disable_adapter():
                    ref, _ = answer_logps(model, batch)
                policy, counts = answer_logps(model, batch)
            loss, margin = dpo_loss(policy[:n], policy[n:], ref[:n], ref[n:], s["beta"])
            if s["sft_weight"]:
                loss = loss + s["sft_weight"] * (-(policy[:n] / counts[:n]).mean())
            loss.backward()
            torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.0)
            optimizer.step()
            schedule.step()
            optimizer.zero_grad(set_to_none=True)
            step += 1
            window.append(float(loss.detach()))
            wins.append(float((margin.detach() > 0).float().mean()))
            last = step == total_steps
            if throttle.ready(force=last or b == batches_per_epoch - 1):
                loss_value = sum(window) / len(window)
                accuracy = sum(wins) / len(wins)
                window.clear()
                wins.clear()
                elapsed = time.time() - train_started
                events.emit(
                    "train",
                    epoch=epoch,
                    of=s["epochs"],
                    progress=round(step / total_steps, 4),
                    loss=round(loss_value, 4),
                    # Share of pairs where the fix now prefers the right answer more than the base model did.
                    pref=round(accuracy, 4),
                    eta_s=int(elapsed / step * (total_steps - step)),
                    step=step,
                    steps=total_steps,
                )

    seconds = lora_sft.save_adapter(model, out_dir, device, events, started)
    del model, optimizer
    return TrainResult(out_dir, heldout, len(pairs), step, loss_value, seconds)

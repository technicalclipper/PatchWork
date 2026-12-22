"""The trainer's rules, and the decision whether to take a bounty.

    tasks: [sarcasm]          # task types to take ("*" = any a strategy handles)
    max_model_b: 3            # largest base model, billions of parameters
    min_reward: 5             # tokens
    max_entry_fee: 1          # tokens per entry
    max_daily_fees: 10        # tokens of entry fees per day
    gpu_cost_per_hour: 0.40   # what an hour of this GPU costs you, for the estimate
    min_profit_ratio: 2       # reward must be at least this many times the cost
    auto_enter: true          # false: ask before paying an entry fee

`decide` is pure: given a bounty, its spec, the matching strategy and this
machine, it says whether to enter and why, with the cost estimate.
"""

from __future__ import annotations

from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any

import yaml

from .hardware import Gpu
from .methods import get_method
from .strategy import Strategy

TOKEN_UNITS = 10**7  # 7 decimals, like USDC on Stellar
#: Extra time kept free before the deadline, on top of the estimate.
DEADLINE_MARGIN_SECONDS = 120


@dataclass
class Rules:
    tasks: list[str] = field(default_factory=lambda: ["*"])
    max_model_b: float = 3.0
    min_reward: float = 1.0
    max_entry_fee: float = 1.0
    max_daily_fees: float = 10.0
    gpu_cost_per_hour: float = 0.40
    min_profit_ratio: float = 2.0
    auto_enter: bool = True

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> "Rules":
        data = data or {}
        known = {f.name for f in fields(cls)}
        unknown = set(data) - known
        if unknown:
            raise ValueError(f"unknown rules: {', '.join(sorted(unknown))}")
        rules = cls(**data)
        rules.tasks = [str(t).lower() for t in rules.tasks]
        for name in ("max_model_b", "min_reward", "max_entry_fee", "max_daily_fees", "gpu_cost_per_hour", "min_profit_ratio"):
            setattr(rules, name, float(getattr(rules, name)))
        return rules

    @classmethod
    def load(cls, path: str | Path | None) -> "Rules":
        if not path:
            return cls()
        with open(path, encoding="utf-8") as f:
            return cls.from_dict(yaml.safe_load(f))


@dataclass
class Decision:
    enter: bool
    reason: str
    #: Estimated training time, GPU cost (USD) and the entry fee (tokens).
    est_seconds: float | None = None
    est_cost: float | None = None
    entry_fee: float = 0.0
    reward: float = 0.0
    #: False when the method runs on a CPU (no training, only the self-check).
    uses_gpu: bool = True

    def message(self, task: str, params_b: float | None) -> str:
        if not self.enter:
            return f"Skipping: {self.reason}"
        size = f"{params_b:.1f}B" if params_b is not None else "model"
        hours = (self.est_seconds or 0) / 3600
        if not self.uses_gpu:
            return (
                f"Matches rules: {task}, {size}, no GPU needed. Est. {(self.est_seconds or 0) / 60:.0f} min"
                f" + {self.entry_fee:g} entry vs {self.reward:g} reward → entering"
            )
        return (
            f"Matches rules: {task}, {size} fits VRAM. Est. {hours:.2f} GPU-h ≈ ${self.est_cost:.2f}"
            f" + {self.entry_fee:g} entry vs {self.reward:g} reward → entering"
        )


def tokens(units: int | str) -> float:
    return int(units) / TOKEN_UNITS


def decide(
    bounty: dict,
    spec: dict | None,
    strategy: Strategy | None,
    rules: Rules,
    gpu: Gpu | None,
    params_b: float | None,
    train_examples: int,
    now: int,
    level: int = 0,
    fees_today: float = 0.0,
) -> Decision:
    """Whether to enter `bounty` (the API's bounty JSON), and why."""
    reward = tokens(bounty["reward"])
    fee = tokens(bounty["entryFee"])

    def no(reason: str) -> Decision:
        return Decision(False, reason, entry_fee=fee, reward=reward)

    if bounty.get("status") != "open":
        return no(f"bounty is {bounty.get('status')}")
    if not spec:
        return no("its spec could not be loaded")
    task = str(spec.get("task", "")).lower()
    if "*" not in rules.tasks and task not in rules.tasks:
        return no(f"task {task!r} is not in my rules ({', '.join(rules.tasks)})")
    if strategy is None:
        return no(f"no strategy of mine handles task {task!r} with a {spec.get('deliverable', 'lora_adapter')}")
    if level < int(bounty.get("minLevel", 0)):
        return no(f"needs level {bounty['minLevel']}, I am level {level}")
    if reward < rules.min_reward:
        return no(f"reward {reward:g} is below my minimum of {rules.min_reward:g}")
    fee_limit = min(rules.max_entry_fee, strategy.max_entry_fee if strategy.max_entry_fee is not None else rules.max_entry_fee)
    if fee > fee_limit:
        return no(f"entry fee {fee:g} is above my limit of {fee_limit:g}")
    if fees_today + fee > rules.max_daily_fees:
        return no(f"entry fee {fee:g} would pass my daily limit of {rules.max_daily_fees:g} ({fees_today:g} spent today)")
    if params_b is None:
        return no("could not tell the base model's size")
    if params_b > rules.max_model_b:
        return no(f"the {params_b:.1f}B model is larger than my limit of {rules.max_model_b:g}B")
    step = strategy.steps[0]
    method = get_method(step.method)
    needs_gpu = getattr(method, "NEEDS_GPU", True)
    if gpu is None and needs_gpu:
        return no("no CUDA GPU on this machine")
    need = method.vram_gb(params_b)
    if gpu is not None and needs_gpu and need > gpu.vram_gb:
        return no(f"{step.method} on the {params_b:.1f}B model needs about {need:.0f} GB, {gpu.label} has less")

    seconds = method.estimate_seconds(params_b, train_examples, step.params)
    hours = seconds / 3600
    if strategy.max_gpu_hours is not None and hours > strategy.max_gpu_hours:
        return no(f"estimated {hours:.2f} GPU-h is over the strategy's budget of {strategy.max_gpu_hours:g}")
    left = int(bounty["deadline"]) - now
    if left < seconds + DEADLINE_MARGIN_SECONDS:
        return no(f"{max(left, 0)}s left before the deadline, training needs about {seconds + DEADLINE_MARGIN_SECONDS:.0f}s")
    cost = hours * rules.gpu_cost_per_hour if needs_gpu else 0.0
    if reward < rules.min_profit_ratio * (cost + fee):
        return no(f"reward {reward:g} is under {rules.min_profit_ratio:g}x the cost (${cost:.2f} GPU + {fee:g} entry)")
    return Decision(True, "matches", est_seconds=seconds, est_cost=cost, entry_fee=fee, reward=reward, uses_gpu=needs_gpu)

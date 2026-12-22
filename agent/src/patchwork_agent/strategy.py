"""Repair strategies: YAML recipes an agent follows when it takes a bounty.

    strategy: label-lora-sft
    author: patchwork
    matches: [sarcasm]
    steps:
      - method: lora_sft
        rank: 16
        epochs: 2
    budget:
      max_gpu_hours: 1
      max_entry_fee_usdc: 1.0
    deliverable: lora_adapter

See docs/PLAN.md section 12 for the format and the method catalog.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

#: Methods this runner can execute, and the kind of fix each makes.
METHOD_DELIVERABLES = {"lora_sft": "lora_adapter", "dpo": "lora_adapter", "prompt_search": "config_patch", "pretrained": "lora_adapter"}
SUPPORTED_METHODS = tuple(METHOD_DELIVERABLES)
SUPPORTED_DELIVERABLES = ("lora_adapter", "config_patch")
#: A bounty spec's deliverable that accepts either kind.
ANY_DELIVERABLE = "any"


class StrategyError(ValueError):
    pass


@dataclass(frozen=True)
class Step:
    method: str
    params: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Strategy:
    name: str
    author: str
    matches: tuple[str, ...]
    steps: tuple[Step, ...]
    budget: dict[str, Any]
    deliverable: str
    path: Path | None = None

    def matches_spec(self, spec: dict) -> bool:
        """True if this strategy handles the bounty's task and deliverable."""
        if spec.get("deliverable", "lora_adapter") not in (self.deliverable, ANY_DELIVERABLE):
            return False
        task = str(spec.get("task", "")).lower()
        return "*" in self.matches or task in self.matches

    @property
    def max_entry_fee(self) -> float | None:
        value = self.budget.get("max_entry_fee_usdc")
        return None if value is None else float(value)

    @property
    def max_gpu_hours(self) -> float | None:
        value = self.budget.get("max_gpu_hours")
        return None if value is None else float(value)


def parse_strategy(data: Any, path: Path | None = None) -> Strategy:
    where = f"{path}: " if path else ""
    if not isinstance(data, dict):
        raise StrategyError(f"{where}a strategy must be a mapping")
    name = data.get("strategy")
    if not isinstance(name, str) or not name:
        raise StrategyError(f"{where}missing 'strategy' (its name)")
    matches = data.get("matches") or []
    if not isinstance(matches, list) or not all(isinstance(m, str) for m in matches) or not matches:
        raise StrategyError(f"{where}'matches' must be a non-empty list of task names (or '*')")
    deliverable = data.get("deliverable", "lora_adapter")
    if deliverable not in SUPPORTED_DELIVERABLES:
        raise StrategyError(f"{where}deliverable {deliverable!r} is not supported yet ({', '.join(SUPPORTED_DELIVERABLES)})")
    raw_steps = data.get("steps")
    if not isinstance(raw_steps, list) or not raw_steps:
        raise StrategyError(f"{where}'steps' must be a non-empty list")
    steps = []
    for i, raw in enumerate(raw_steps, 1):
        if not isinstance(raw, dict) or not isinstance(raw.get("method"), str):
            raise StrategyError(f"{where}step {i} needs a 'method'")
        method = raw["method"]
        if method not in SUPPORTED_METHODS:
            raise StrategyError(f"{where}step {i}: method {method!r} is not supported yet ({', '.join(SUPPORTED_METHODS)})")
        steps.append(Step(method, {k: v for k, v in raw.items() if k != "method"}))
    if len(steps) != 1:
        raise StrategyError(f"{where}this runner executes one training step per strategy for now")
    made = METHOD_DELIVERABLES[steps[0].method]
    if "deliverable" in data and made != deliverable:
        raise StrategyError(f"{where}method {steps[0].method!r} makes a {made}, not a {deliverable}")
    deliverable = made
    try:
        from .methods import get_method

        get_method(steps[0].method).settings(steps[0].params)
    except ValueError as e:
        raise StrategyError(f"{where}{e}") from e
    budget = data.get("budget") or {}
    if not isinstance(budget, dict):
        raise StrategyError(f"{where}'budget' must be a mapping")
    return Strategy(
        name=name,
        author=str(data.get("author", "")),
        matches=tuple(m.lower() for m in matches),
        steps=tuple(steps),
        budget=budget,
        deliverable=deliverable,
        path=path,
    )


def load_strategy(path: str | Path) -> Strategy:
    path = Path(path)
    with open(path, encoding="utf-8") as f:
        return parse_strategy(yaml.safe_load(f), path)


def load_strategies(folder: str | Path) -> list[Strategy]:
    folder = Path(folder)
    return [load_strategy(p) for p in sorted(folder.glob("*.y*ml"))]


def pick_strategy(strategies: list[Strategy], spec: dict) -> Strategy | None:
    for strategy in strategies:
        if strategy.matches_spec(spec):
            return strategy
    return None

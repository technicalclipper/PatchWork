"""Prompt search: a config patch (system prompt + worked examples), no training.

Searches in two passes, scoring every candidate with the evaluator's own
scorer on a slice of the training pool:

1. System prompts: none (the model's default) and each candidate prompt.
2. Worked examples: with the best prompt, a few random draws of k examples
   for each k, balanced across the answers. Examples come from the rest of
   the pool, never from the slice they are scored on.

The best candidate becomes `patch.json` (see patchwork_eval.patch). It needs
no GPU training and the fix is a few KB, but it can only reach what the base
model can already do when asked well.
"""

from __future__ import annotations

import json
import random
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from patchwork_eval.patch import ConfigPatch

from ..events import Events
from .lora_sft import TrainResult, split

DELIVERABLE = "config_patch"

#: Candidate system prompts per task, used when the strategy gives none.
DEFAULT_PROMPTS: dict[str, list[str]] = {
    "sarcasm": [
        "You are a careful news editor. Some headlines are satire: they report something absurd, "
        "exaggerated or painfully obvious in a straight-faced news style. Answer yes if a headline is "
        "sarcastic or satirical, no if it is genuine news.",
        "You classify news headlines. Sarcastic headlines use irony, deadpan exaggeration or mock "
        "seriousness about trivial things. Straight headlines report real events plainly. Reply with "
        "one word: yes or no.",
        "Read the headline literally and ask whether a real newspaper would print it. If it only makes "
        "sense as a joke, it is sarcastic: answer yes. Otherwise answer no.",
    ],
}
GENERIC_PROMPTS = ["Read the question carefully and answer with the single best option."]

DEFAULTS: dict[str, Any] = {
    "system_prompts": None,
    "shots": [4, 8],
    "draws": 2,
    "search_examples": 300,
    "holdout": 200,
    "seed": 0,
}

#: Seconds per (billion parameters x scored example x prompt length factor).
SECONDS_PER_BPARAM_EXAMPLE = 0.01
LOAD_SECONDS_PER_BPARAM = 30.0


def settings(params: dict[str, Any]) -> dict[str, Any]:
    unknown = set(params) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"prompt_search: unknown parameters {sorted(unknown)}")
    out = {**DEFAULTS, **params}
    for key in ("draws", "search_examples", "holdout", "seed"):
        out[key] = int(out[key])
    out["shots"] = sorted({int(k) for k in out["shots"]})
    if any(k < 1 or k > 16 for k in out["shots"]) or out["draws"] < 1 or out["search_examples"] < 10:
        raise ValueError("prompt_search: shots must be 1-16, draws at least 1, search_examples at least 10")
    prompts = out["system_prompts"]
    if prompts is not None and (not isinstance(prompts, list) or not all(isinstance(p, str) and p.strip() for p in prompts)):
        raise ValueError("prompt_search: system_prompts must be a list of non-empty strings")
    return out


def candidate_count(s: dict[str, Any], task_name: str) -> tuple[int, int]:
    """(prompt candidates, example candidates)."""
    prompts = s["system_prompts"] or DEFAULT_PROMPTS.get(task_name, GENERIC_PROMPTS)
    return 1 + len(prompts), len(s["shots"]) * s["draws"]


def vram_gb(params_b: float) -> float:
    """Scoring only, in float32: the weights plus activations for long few-shot prompts."""
    return params_b * 4 * 1.1 + 1.0


def estimate_seconds(params_b: float, n_examples: int, params: dict[str, Any], task_name: str = "") -> float:
    s = settings(params)
    n = min(s["search_examples"], max(n_examples - s["holdout"], 0))
    prompts, shots = candidate_count(s, task_name)
    # Few-shot prompts are about (k + 1) times longer.
    work = prompts + sum((k + 1) * s["draws"] for k in s["shots"])
    return params_b * (SECONDS_PER_BPARAM_EXAMPLE * n * work + LOAD_SECONDS_PER_BPARAM)


def pick_examples(pool: list[dict], task, k: int, rng: random.Random) -> list[dict]:
    """k examples spread as evenly as possible across the answers, in random order."""
    by_answer: dict[int, list[dict]] = {}
    for ex in pool:
        by_answer.setdefault(task.gold(ex), []).append(ex)
    for rows in by_answer.values():
        rng.shuffle(rows)
    picked: list[dict] = []
    while len(picked) < k and any(by_answer.values()):
        for answer in sorted(by_answer):
            if by_answer[answer] and len(picked) < k:
                picked.append(by_answer[answer].pop())
    rng.shuffle(picked)
    return picked


@dataclass
class Candidate:
    patch: ConfigPatch
    score_bps: int
    label: str


def train(
    model_id: str,
    task,
    rows: list[dict],
    out_dir: str | Path,
    params: dict[str, Any],
    events: Events,
    device: str | None = None,
) -> TrainResult:
    from patchwork_eval.model import load
    from patchwork_eval.score import evaluate

    s = settings(params)
    out_dir = Path(out_dir)
    started = time.time()
    rng = random.Random(s["seed"])

    train_rows, heldout = split(rows, s["holdout"], s["seed"])
    search, pool = train_rows[: s["search_examples"]], train_rows[s["search_examples"] :]
    if len(search) < 10:
        raise ValueError("not enough examples to search on")
    prompts = s["system_prompts"] or DEFAULT_PROMPTS.get(task.name, GENERIC_PROMPTS)
    n_prompts, n_shots = candidate_count(s, task.name)
    if not pool:
        n_shots = 0
    total = n_prompts + n_shots

    events.act(f"Loading {model_id} for scoring (float32, as the evaluator)")
    model, tokenizer = load(model_id, device=device)
    events.act(
        f"Prompt search: {n_prompts} system prompts, then {n_shots} sets of worked examples "
        f"({', '.join(map(str, s['shots']))} examples x {s['draws']} draws), each scored on {len(search)} "
        f"training examples. {len(heldout)} held out for the self-check"
    )

    tried: list[Candidate] = []

    def best_of(candidates: list[Candidate]) -> Candidate:
        # Highest score; ties go to the earlier (simpler) candidate.
        return max(candidates, key=lambda c: (c.score_bps, -candidates.index(c)))

    def score(patch: ConfigPatch, label: str) -> None:
        result = evaluate(model, tokenizer, patch.apply(task), search)
        tried.append(Candidate(patch, result.score_bps, label))
        step = len(tried)
        best = best_of(tried)
        elapsed = time.time() - started
        events.emit(
            "train",
            progress=round(step / total, 4),
            step=step,
            steps=total,
            score=result.score_bps,
            best=best.score_bps,
            candidate=label,
            eta_s=int(elapsed / step * (total - step)),
        )

    # Pass 1: system prompts. "none" keeps the model's default system message.
    score(ConfigPatch(task=task.name, system_prompt=None, few_shot=()), "no system prompt")
    for i, prompt in enumerate(prompts, 1):
        score(ConfigPatch(task=task.name, system_prompt=prompt), f"system prompt {i}")
    first = best_of(tried)
    system = first.patch.system_prompt
    events.think(f"Best system prompt: {first.label}, {first.score_bps / 100:.1f}% on the search set (no system prompt: {tried[0].score_bps / 100:.1f}%)")

    # Pass 2: worked examples on top of the best prompt.
    if pool:
        for k in s["shots"]:
            for d in range(1, s["draws"] + 1):
                shots = tuple(pick_examples(pool, task, k, rng))
                score(ConfigPatch(task=task.name, system_prompt=system, few_shot=shots), f"{k} examples, draw {d}")

    # The unchanged model (first candidate) is only a baseline: a patch must change something.
    best = best_of(tried[1:])
    step = len(tried)

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "patch.json").write_text(best.patch.dumps(), encoding="utf-8")
    (out_dir / "README.md").write_text(
        f"# Config patch for {model_id}\n\n"
        f"Found by prompt search: {best.label}, {best.score_bps / 100:.1f}% on {len(search)} training examples.\n\n"
        "Use `system_prompt` as the system message and put each `few_shot` example before the question as "
        "an earlier user turn (the task's prompt) and assistant turn (its answer).\n",
        encoding="utf-8",
    )
    del model
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except ImportError:
        pass
    seconds = time.time() - started
    events.act(
        f"Config patch saved: {best.label}, {best.score_bps / 100:.1f}% on the search set "
        f"({(out_dir / 'patch.json').stat().st_size / 1000:.1f} KB) after {seconds:.0f}s"
    )
    (out_dir.parent / "search.json").write_text(
        json.dumps([{"candidate": c.label, "score_bps": c.score_bps} for c in tried], indent=2) + "\n", encoding="utf-8"
    )
    return TrainResult(out_dir, heldout, len(search), step, float("nan"), seconds)

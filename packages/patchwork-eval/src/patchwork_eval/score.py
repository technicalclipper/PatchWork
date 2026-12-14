"""Scores a model (optionally with a LoRA adapter) on a task.

For each example the prompt goes through the model's chat template and the
model picks the answer whose first token is most likely next. Several
spellings of each answer ("yes", "Yes", " yes") are pooled, so the score
doesn't depend on capitalisation habits. Scores are integers in basis points
(10_000 = 100%), matching the contract.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import torch

from .tasks import Task

MAX_BPS = 10_000


@dataclass
class Result:
    task: str
    total: int
    correct: int
    score_bps: int
    #: Per-example: id, gold index, predicted index, and choice log-probs.
    predictions: list[dict] = field(default_factory=list)

    @property
    def accuracy(self) -> float:
        return self.correct / self.total if self.total else 0.0

    def summary(self) -> dict:
        return {
            "task": self.task,
            "total": self.total,
            "correct": self.correct,
            "score_bps": self.score_bps,
        }


def to_bps(correct: int, total: int) -> int:
    """Floor of correct / total in basis points."""
    if total <= 0:
        return 0
    return correct * MAX_BPS // total


def choice_token_ids(tokenizer, choices: tuple[str, ...]) -> list[list[int]]:
    """First-token ids for each choice and its common spellings.

    Raises if two choices share a token, which would make them ambiguous.
    """
    ids: list[list[int]] = []
    seen: dict[int, str] = {}
    for choice in choices:
        variants = {choice, choice.lower(), choice.capitalize(), choice.upper()}
        variants |= {" " + v for v in list(variants)}
        token_ids = sorted(
            {tokenizer.encode(v, add_special_tokens=False)[0] for v in variants}
        )
        for tid in token_ids:
            if tid in seen and seen[tid] != choice:
                raise ValueError(f"choices {seen[tid]!r} and {choice!r} share token {tid}")
            seen[tid] = choice
        ids.append(token_ids)
    return ids


def pick(logprobs: torch.Tensor, choice_ids: list[list[int]]) -> tuple[int, list[float]]:
    """Index of the most likely choice, and each choice's pooled log-prob.

    `logprobs` is the next-token log-softmax for one example. Ties go to the
    lower index so results are fully deterministic.
    """
    pooled = [float(torch.logsumexp(logprobs[ids], dim=0)) for ids in choice_ids]
    best = max(range(len(pooled)), key=lambda i: (pooled[i], -i))
    return best, pooled


@torch.inference_mode()
def evaluate(model, tokenizer, task: Task, examples: list[dict], batch_size: int = 16) -> Result:
    choice_ids = choice_token_ids(tokenizer, task.choices)
    device = next(model.parameters()).device
    predictions: list[dict] = []
    correct = 0

    for start in range(0, len(examples), batch_size):
        batch = examples[start : start + batch_size]
        texts = [
            tokenizer.apply_chat_template(
                task.prompt(ex), tokenize=False, add_generation_prompt=True
            )
            for ex in batch
        ]
        enc = tokenizer(texts, return_tensors="pt", padding=True).to(device)
        # Only the last position matters: skip the full-vocabulary logits for the
        # rest of the prompt (several GB per batch with a 152k vocabulary).
        logits = model(**enc, logits_to_keep=1).logits[:, -1, :].float()
        logprobs = torch.log_softmax(logits, dim=-1).cpu()

        for ex, lp in zip(batch, logprobs):
            gold = task.gold(ex)
            pred, pooled = pick(lp, choice_ids)
            correct += int(pred == gold)
            predictions.append(
                {
                    "id": ex.get("id"),
                    "gold": gold,
                    "pred": pred,
                    "logprobs": [round(p, 4) if math.isfinite(p) else p for p in pooled],
                }
            )

    return Result(
        task=task.name,
        total=len(examples),
        correct=correct,
        score_bps=to_bps(correct, len(examples)),
        predictions=predictions,
    )

"""Self-check: score a trained fix the way the evaluator will, before paying to submit it.

Uses patchwork-eval (the evaluator's own scorer, float32) on sets the agent
can see: the bounty's public examples, examples it held out from training,
and the public regression set. The hidden test set is never available to the
agent, so the held-out score is its estimate of the hidden score.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from pathlib import Path

from patchwork_eval.score import evaluate
from patchwork_eval.tasks import MMLU

from .events import Events


@dataclass
class SelfCheck:
    target_bps: int
    max_regression_bps: int
    scores: dict[str, int] = field(default_factory=dict)
    base_regression_bps: int | None = None
    regression_bps: int | None = None

    @property
    def regression_drop_bps(self) -> int:
        if self.base_regression_bps is None or self.regression_bps is None:
            return 0
        return max(0, self.base_regression_bps - self.regression_bps)

    @property
    def estimate_bps(self) -> int:
        """Best guess at the hidden-test score: the held-out set, else public."""
        return self.scores.get("heldout", self.scores.get("public", 0))

    @property
    def passes(self) -> bool:
        """Every task set reaches the target and the regression stays within the limit."""
        return (
            bool(self.scores)
            and all(score >= self.target_bps for score in self.scores.values())
            and self.regression_drop_bps <= self.max_regression_bps
        )

    def to_dict(self) -> dict:
        return {
            **asdict(self),
            "regression_drop_bps": self.regression_drop_bps,
            "estimate_bps": self.estimate_bps,
            "passes": self.passes,
        }


def _rows_key(model_id: str, rows: list[dict]) -> str:
    digest = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()[:16]
    return f"{model_id}:{digest}"


def base_regression(model, tokenizer, model_id: str, rows: list[dict], cache: Path | None) -> int:
    """The base model's regression score, cached per model and set (it never changes)."""
    key = _rows_key(model_id, rows)
    known = {}
    if cache and cache.exists():
        known = json.loads(cache.read_text(encoding="utf-8"))
        if key in known:
            return int(known[key])
    score = evaluate(model, tokenizer, MMLU, rows).score_bps
    if cache:
        known[key] = score
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(known, indent=2) + "\n", encoding="utf-8")
    return score


def self_check(
    model_id: str,
    fix_dir: str | Path,
    task,
    sets: dict[str, list[dict]],
    regression: list[dict] | None,
    target_bps: int,
    max_regression_bps: int,
    events: Events,
    device: str | None = None,
    cache: Path | None = None,
) -> SelfCheck:
    import torch
    from peft import PeftModel
    from patchwork_eval.model import load

    result = SelfCheck(target_bps=target_bps, max_regression_bps=max_regression_bps)
    events.act("Self-check: scoring the fix with patchwork-eval (float32, same as the evaluator)")
    model, tokenizer = load(model_id, device=device)

    if regression:
        result.base_regression_bps = base_regression(model, tokenizer, model_id, regression, cache)

    fix_dir = Path(fix_dir)
    regression_task = MMLU
    if (fix_dir / "patch.json").exists():
        # A config patch: the base model with patched prompts, as the evaluator scores it.
        from patchwork_eval.patch import parse_patch

        patch = parse_patch((fix_dir / "patch.json").read_bytes(), task)
        patched = model
        task, regression_task = patch.apply(task), patch.apply(MMLU, with_examples=False)
    else:
        patched = PeftModel.from_pretrained(model, str(fix_dir))
        patched.eval()
    for name, rows in sets.items():
        if not rows:
            continue
        score = evaluate(patched, tokenizer, task, rows).score_bps
        result.scores[name] = score
        events.emit("eval", set=name, score=score, target=target_bps, total=len(rows))
    if regression:
        result.regression_bps = evaluate(patched, tokenizer, regression_task, regression).score_bps
        events.emit(
            "eval",
            set="regression",
            score=result.regression_bps,
            base=result.base_regression_bps,
            drop=result.regression_drop_bps,
            limit=max_regression_bps,
            total=len(regression),
        )

    del patched, model
    if torch.cuda.is_available() and torch.cuda.device_count() > 0:
        torch.cuda.empty_cache()
    return result

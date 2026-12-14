"""Opens a sealed fix and scores it against a bounty.

The base model is loaded once. Each fix's LoRA adapter is attached, scored
on the hidden test set and the regression set, then removed again, so one
evaluator process can score many fixes.
"""

from __future__ import annotations

import json
import shutil
import tempfile
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from patchwork_eval.data import read_jsonl
from patchwork_eval.model import load
from patchwork_eval.score import evaluate
from patchwork_eval.tasks import MMLU, Task, get_task
from patchwork_seal import FixError, open_fix, unpack_adapter


@dataclass(frozen=True)
class BountyData:
    """What the evaluator needs to score fixes for one bounty."""

    base_model: str
    task: Task
    target_bps: int
    max_regression_bps: int
    hidden_test: list[dict]
    regression: list[dict]

    @classmethod
    def from_files(cls, spec_path: Path, hidden_test_path: Path, root: Path) -> "BountyData":
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        return cls(
            base_model=spec["model"]["base"],
            task=get_task(spec["task"]),
            target_bps=int(spec["target_score_bps"]),
            max_regression_bps=int(spec["max_regression_bps"]),
            hidden_test=read_jsonl(hidden_test_path),
            regression=read_jsonl(root / spec["data"]["regression"]),
        )


@dataclass
class ScoreReport:
    fix_hash: str
    #: Hidden-test score in basis points.
    score_bps: int
    #: Base minus patched score on the regression set (positive = worse).
    regression_bps: int
    base_regression_bps: int
    patched_regression_bps: int
    #: Regression within the limit.
    clean: bool
    #: Clean and score >= target: can win.
    eligible: bool
    test_total: int
    regression_total: int
    adapter_base_model: str | None
    seconds: float

    def to_dict(self) -> dict:
        return asdict(self)


def open_submission(blob: bytes, sealed_key: bytes, fix_hash: str, evaluator_secret: bytes) -> bytes:
    """Decrypts a submitted fix and checks it matches the on-chain hash.

    Cheap, so it runs before the model is loaded: a fix that can't be opened
    is rejected without spending GPU time.
    """
    archive, _key = open_fix(blob, sealed_key, evaluator_secret, fix_hash)
    return archive


class Scorer:
    def __init__(self, base_model: str, device: str | None = None):
        self.base_model = base_model
        self.model, self.tokenizer = load(base_model, device=device)
        self._base_scores: dict[int, int] = {}

    def base_score(self, task: Task, examples: list[dict]) -> int:
        """Score of the unmodified base model (cached per dataset)."""
        key = id(examples)
        if key not in self._base_scores:
            self._base_scores[key] = evaluate(self.model, self.tokenizer, task, examples).score_bps
        return self._base_scores[key]

    def score_adapter(self, adapter_dir: Path, bounty: BountyData) -> tuple[int, int]:
        """(hidden-test score, regression-set score) with the adapter attached."""
        from peft import PeftModel

        try:
            patched = PeftModel.from_pretrained(self.model, str(adapter_dir), is_trainable=False)
        except Exception as e:  # shape or module mismatch, bad weights file, ...
            raise FixError(f"adapter does not fit {self.base_model}: {e}") from e
        patched.eval()
        try:
            test = evaluate(patched, self.tokenizer, bounty.task, bounty.hidden_test)
            reg = evaluate(patched, self.tokenizer, MMLU, bounty.regression)
        finally:
            # Detach the LoRA layers so the next fix starts from the clean base.
            self.model = patched.unload()
        return test.score_bps, reg.score_bps

    def score_fix(self, bounty: BountyData, archive: bytes, fix_hash: str, work_dir: Path) -> ScoreReport:
        """Unpacks and scores one fix archive (already opened with `open_submission`)."""
        if bounty.base_model != self.base_model:
            raise ValueError(f"scorer is loaded with {self.base_model}, bounty uses {bounty.base_model}")
        t0 = time.time()

        work_dir.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix="fix-", dir=work_dir))
        try:
            adapter_dir = unpack_adapter(archive, tmp)
            config = json.loads((adapter_dir / "adapter_config.json").read_text(encoding="utf-8"))
            base_reg = self.base_score(MMLU, bounty.regression)
            score, patched_reg = self.score_adapter(adapter_dir, bounty)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

        regression = base_reg - patched_reg
        clean = regression <= bounty.max_regression_bps
        return ScoreReport(
            fix_hash=fix_hash.lower(),
            score_bps=score,
            regression_bps=regression,
            base_regression_bps=base_reg,
            patched_regression_bps=patched_reg,
            clean=clean,
            eligible=clean and score >= bounty.target_bps,
            test_total=len(bounty.hidden_test),
            regression_total=len(bounty.regression),
            adapter_base_model=config.get("base_model_name_or_path"),
            seconds=round(time.time() - t0, 1),
        )

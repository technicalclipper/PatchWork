"""Opens a sealed fix and scores it against a bounty.

The base model is loaded once. A LoRA adapter is attached, scored on the
hidden test set and the regression set, then removed again, so one evaluator
process can score many fixes. A config patch changes the prompts instead
(its system prompt also applies to the regression set) and scores on the
unchanged base model.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

from patchwork_eval.data import read_jsonl
from patchwork_eval.model import load
from patchwork_eval.patch import ConfigPatch, PatchError, parse_patch
from patchwork_eval.score import Result, evaluate
from patchwork_eval.tasks import MMLU, Task, get_task
from patchwork_seal import CONFIG_PATCH, LORA_ADAPTER, FixError, open_fix, unpack_fix

#: Bounty spec value accepting either kind of fix.
ANY_DELIVERABLE = "any"
DELIVERABLES = (LORA_ADAPTER, CONFIG_PATCH, ANY_DELIVERABLE)


@dataclass(frozen=True)
class BountyData:
    """What the evaluator needs to score fixes for one bounty."""

    base_model: str
    task: Task
    target_bps: int
    max_regression_bps: int
    hidden_test: list[dict]
    regression: list[dict]
    #: The bounty's public examples: scored with and without the fix for the
    #: public before/after view (they are public already, so nothing leaks).
    public_examples: list[dict] = field(default_factory=list)
    #: The kind of fix the bounty asks for: lora_adapter, config_patch or any.
    deliverable: str = LORA_ADAPTER

    def accepts(self, kind: str) -> bool:
        return self.deliverable in (kind, ANY_DELIVERABLE)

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
            public_examples=(
                read_jsonl(root / spec["data"]["public_examples"])
                if spec["data"].get("public_examples")
                else []
            ),
            deliverable=spec.get("deliverable", LORA_ADAPTER),
        )


@dataclass
class ScoreReport:
    fix_hash: str
    #: lora_adapter or config_patch.
    kind: str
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
    #: Base and patched answers on the public examples:
    #: {id, input, answer, base, patched}, answers as the task's choice words.
    examples: list[dict] = field(default_factory=list)
    #: Public-example scores without and with the fix.
    public_base_bps: int | None = None
    public_patched_bps: int | None = None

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
        self._base: dict[str, Result] = {}

    def base_result(self, task: Task, examples: list[dict]) -> Result:
        """The unmodified base model's result, cached by the dataset's content."""
        key = task.name + ":" + hashlib.sha256(json.dumps(examples, sort_keys=True).encode()).hexdigest()
        if key not in self._base:
            self._base[key] = evaluate(self.model, self.tokenizer, task, examples)
        return self._base[key]

    def base_score(self, task: Task, examples: list[dict]) -> int:
        return self.base_result(task, examples).score_bps

    def score_adapter(self, adapter_dir: Path, bounty: BountyData) -> tuple[int, int]:
        """(hidden-test score, regression-set score) with the adapter attached."""
        test, reg, _ = self._score_adapter(adapter_dir, bounty)
        return test, reg

    def _score_patch(self, patch: ConfigPatch, bounty: BountyData) -> tuple[int, int, Result | None]:
        """Scores the base model with the patch's prompts."""
        task = patch.apply(bounty.task)
        test = evaluate(self.model, self.tokenizer, task, bounty.hidden_test)
        reg = evaluate(self.model, self.tokenizer, patch.apply(MMLU, with_examples=False), bounty.regression)
        public = evaluate(self.model, self.tokenizer, task, bounty.public_examples) if bounty.public_examples else None
        return test.score_bps, reg.score_bps, public

    def _score_adapter(self, adapter_dir: Path, bounty: BountyData) -> tuple[int, int, Result | None]:
        from peft import PeftModel

        try:
            patched = PeftModel.from_pretrained(self.model, str(adapter_dir), is_trainable=False)
        except Exception as e:  # shape or module mismatch, bad weights file, ...
            raise FixError(f"adapter does not fit {self.base_model}: {e}") from e
        patched.eval()
        try:
            test = evaluate(patched, self.tokenizer, bounty.task, bounty.hidden_test)
            reg = evaluate(patched, self.tokenizer, MMLU, bounty.regression)
            public = (
                evaluate(patched, self.tokenizer, bounty.task, bounty.public_examples)
                if bounty.public_examples
                else None
            )
        finally:
            # Detach the LoRA layers so the next fix starts from the clean base.
            self.model = patched.unload()
        return test.score_bps, reg.score_bps, public

    def score_fix(self, bounty: BountyData, archive: bytes, fix_hash: str, work_dir: Path) -> ScoreReport:
        """Unpacks and scores one fix archive (already opened with `open_submission`)."""
        if bounty.base_model != self.base_model:
            raise ValueError(f"scorer is loaded with {self.base_model}, bounty uses {bounty.base_model}")
        t0 = time.time()

        work_dir.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix="fix-", dir=work_dir))
        try:
            kind, fix_dir = unpack_fix(archive, tmp)
            if not bounty.accepts(kind):
                raise FixError(f"this bounty asks for a {bounty.deliverable}, the fix is a {kind}")
            base_reg = self.base_score(MMLU, bounty.regression)
            base_public = (
                self.base_result(bounty.task, bounty.public_examples) if bounty.public_examples else None
            )
            if kind == CONFIG_PATCH:
                try:
                    patch = parse_patch((fix_dir / "patch.json").read_bytes(), bounty.task)
                except PatchError as e:
                    raise FixError(str(e)) from e
                adapter_base = None
                score, patched_reg, public = self._score_patch(patch, bounty)
            else:
                config = json.loads((fix_dir / "adapter_config.json").read_text(encoding="utf-8"))
                adapter_base = config.get("base_model_name_or_path")
                score, patched_reg, public = self._score_adapter(fix_dir, bounty)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

        regression = base_reg - patched_reg
        clean = regression <= bounty.max_regression_bps
        return ScoreReport(
            fix_hash=fix_hash.lower(),
            kind=kind,
            score_bps=score,
            regression_bps=regression,
            base_regression_bps=base_reg,
            patched_regression_bps=patched_reg,
            clean=clean,
            eligible=clean and score >= bounty.target_bps,
            test_total=len(bounty.hidden_test),
            regression_total=len(bounty.regression),
            adapter_base_model=adapter_base,
            seconds=round(time.time() - t0, 1),
            examples=compare(bounty.task, bounty.public_examples, base_public, public),
            public_base_bps=base_public.score_bps if base_public else None,
            public_patched_bps=public.score_bps if public else None,
        )


def compare(task: Task, examples: list[dict], base: Result | None, patched: Result | None) -> list[dict]:
    """Per-example answers without and with the fix, as the task's choice words."""
    if base is None or patched is None:
        return []
    rows = []
    for ex, b, p in zip(examples, base.predictions, patched.predictions):
        rows.append(
            {
                "id": ex.get("id"),
                "input": ex.get("text") or ex.get("question") or "",
                "answer": task.choices[b["gold"]],
                "base": task.choices[b["pred"]],
                "patched": task.choices[p["pred"]],
            }
        )
    return rows

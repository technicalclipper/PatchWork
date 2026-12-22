"""One repair job: train a fix for a bounty with a strategy, then self-check it.

Works the same from the loop (files downloaded from the API) and offline
(`patchwork-agent train --spec ...` on local files).
"""

from __future__ import annotations

import json
import math
import time
from dataclasses import dataclass
from pathlib import Path

from patchwork_eval.data import read_jsonl
from patchwork_eval.tasks import get_task

from .events import Events
from .methods import get_method
from .selfcheck import SelfCheck, self_check
from .strategy import Strategy


@dataclass
class JobFiles:
    """Local copies of the bounty's public files."""

    train_pool: Path
    public_examples: Path | None = None
    regression: Path | None = None


@dataclass
class JobResult:
    #: The fix: an adapter directory or a config patch directory.
    fix_dir: Path
    check: SelfCheck
    seconds: float
    report: Path


def run_job(
    spec: dict,
    files: JobFiles,
    strategy: Strategy,
    work_dir: str | Path,
    events: Events,
    target_bps: int | None = None,
    max_regression_bps: int | None = None,
    device: str | None = None,
) -> JobResult:
    started = time.time()
    work_dir = Path(work_dir)
    task = get_task(spec["task"])
    model_id = spec["model"]["base"]
    target = int(target_bps if target_bps is not None else spec["target_score_bps"])
    limit = int(max_regression_bps if max_regression_bps is not None else spec["max_regression_bps"])

    step = strategy.steps[0]
    method = get_method(step.method)
    events.think(
        f"Strategy {strategy.name}: {step.method} on {model_id}. Target {target / 100:.2f}%, "
        f"regression limit {limit / 100:.2f}%"
    )
    rows = read_jsonl(files.train_pool)
    trained = method.train(model_id, task, rows, work_dir / "fix", step.params, events, device=device)

    sets = {"heldout": trained.heldout}
    if files.public_examples:
        sets["public"] = read_jsonl(files.public_examples)
    regression = read_jsonl(files.regression) if files.regression else None
    check = self_check(
        model_id,
        trained.fix_dir,
        task,
        sets,
        regression,
        target,
        limit,
        events,
        device=device,
        cache=work_dir.parent / "base-scores.json",
    )

    seconds = time.time() - started
    report = work_dir / "report.json"
    report.write_text(
        json.dumps(
            {
                "strategy": strategy.name,
                "method": step.method,
                "deliverable": method.DELIVERABLE,
                "params": method.settings(step.params),
                "model": model_id,
                "task": task.name,
                "train_examples": trained.train_examples,
                "steps": trained.steps,
                "final_loss": None if math.isnan(trained.final_loss) else trained.final_loss,
                "train_seconds": round(trained.seconds, 1),
                "seconds": round(seconds, 1),
                "self_check": check.to_dict(),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    if check.passes:
        events.think(
            f"Self-check passed: estimate {check.estimate_bps / 100:.2f}% vs target {target / 100:.2f}%, "
            f"regression drop {check.regression_drop_bps / 100:.2f}%"
        )
    else:
        events.think(
            f"Self-check failed: estimate {check.estimate_bps / 100:.2f}% vs target {target / 100:.2f}%, "
            f"regression drop {check.regression_drop_bps / 100:.2f}% (limit {limit / 100:.2f}%). Not submitting"
        )
    return JobResult(trained.fix_dir, check, seconds, report)

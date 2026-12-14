"""Scores the demo base model on every demo set and writes demo/bounty/baseline.json.

Also marks which public examples the base model gets wrong, so the bounty
page can show them as the "failures" the owner is paying to fix.

Usage: uv run python demo/scripts/run_baseline.py [--device cuda|cpu]
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import torch

from patchwork_eval.data import read_jsonl
from patchwork_eval.model import load
from patchwork_eval.score import evaluate
from patchwork_eval.tasks import MMLU, SARCASM

ROOT = Path(__file__).resolve().parents[2]
BOUNTY = ROOT / "demo" / "bounty"
MODEL = "Qwen/Qwen2.5-0.5B-Instruct"


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--device")
    args = p.parse_args()

    t0 = time.time()
    model, tok = load(MODEL, device=args.device)
    device = str(next(model.parameters()).device)

    sets = {
        "hidden_test": (SARCASM, read_jsonl(BOUNTY / "hidden" / "test.jsonl")),
        "public_examples": (SARCASM, read_jsonl(BOUNTY / "public_examples.jsonl")),
        "regression": (MMLU, read_jsonl(BOUNTY / "regression.jsonl")),
    }
    report: dict = {"model": MODEL, "device": device, "dtype": "float32", "scores": {}}
    public_failures: list[str] = []

    for name, (task, rows) in sets.items():
        result = evaluate(model, tok, task, rows)
        report["scores"][name] = result.summary()
        print(f"{name:16s} {result.correct:4d}/{result.total:<4d} = {result.score_bps / 100:.2f}%")

        if task is SARCASM:
            # How the model errs: how often it calls things sarcastic.
            said_yes = sum(1 for pr in result.predictions if pr["pred"] == 0)
            report["scores"][name]["predicted_sarcastic"] = said_yes
        if name == "public_examples":
            public_failures = [pr["id"] for pr in result.predictions if pr["pred"] != pr["gold"]]

    report["public_failures"] = public_failures
    report["seconds"] = round(time.time() - t0, 1)
    report["torch"] = torch.__version__

    out = BOUNTY / "baseline.json"
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {out.relative_to(ROOT)} in {report['seconds']}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())

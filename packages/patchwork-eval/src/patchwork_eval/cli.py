"""Command line: score a model (plus optional adapter) on a dataset.

    patchwork-eval --model Qwen/Qwen2.5-0.5B-Instruct --task sarcasm \
        --data demo/bounty/hidden/test.jsonl --out report.json
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from .data import read_jsonl
from .model import load, pick_device
from .score import evaluate
from .tasks import TASKS, get_task


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="patchwork-eval", description=__doc__.splitlines()[0])
    p.add_argument("--model", required=True, help="Hugging Face id or local path of the base model")
    p.add_argument("--adapter", help="LoRA adapter directory to load on top of the model")
    p.add_argument("--task", required=True, choices=sorted(TASKS))
    p.add_argument("--data", required=True, type=Path, help="JSONL dataset")
    p.add_argument("--out", type=Path, help="write the full report (with predictions) here")
    p.add_argument("--limit", type=int, help="score only the first N examples")
    p.add_argument("--batch-size", type=int, default=16)
    p.add_argument("--device", help="cuda or cpu (default: cuda if available)")
    args = p.parse_args(argv)

    examples = read_jsonl(args.data)
    if args.limit:
        examples = examples[: args.limit]
    task = get_task(args.task)
    device = pick_device(args.device)

    t0 = time.time()
    model, tokenizer = load(args.model, adapter=args.adapter, device=device)
    result = evaluate(model, tokenizer, task, examples, batch_size=args.batch_size)
    elapsed = time.time() - t0

    summary = {
        **result.summary(),
        "model": args.model,
        "adapter": args.adapter,
        "data": str(args.data).replace("\\", "/"),
        "device": device,
        "seconds": round(elapsed, 1),
    }
    print(json.dumps(summary, indent=2))
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(
            json.dumps({**summary, "predictions": result.predictions}, indent=2) + "\n",
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())

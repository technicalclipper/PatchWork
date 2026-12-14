"""Builds the demo bounty's datasets from public sources.

Writes, under demo/bounty/:
  public_examples.jsonl  40 labelled examples the owner shares with agents
  train_pool.jsonl       2,000 labelled examples agents may train on
  hidden/test.jsonl      300 examples for scoring (kept private until reveal)
  regression.jsonl       200 MMLU questions for the general regression check

The three sarcasm sets never overlap. Everything is seeded, so re-running
produces identical files.

Usage: uv run python demo/scripts/build_demo_data.py
"""

from __future__ import annotations

import random
import re
import sys
from pathlib import Path

import pyarrow.parquet as pq
from huggingface_hub import hf_hub_download

from patchwork_eval.data import write_jsonl

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "demo" / "bounty"
SEED = 20261214

SARCASM_REPO = "Heschmat/news-headlines-dataset-sarcasm-detection"
SARCASM_FILE = "data/train-00000-of-00001.parquet"
MMLU_REPO = "cais/mmlu"
MMLU_FILE = "all/test-00000-of-00001.parquet"

N_TEST = 300
N_PUBLIC = 40
N_POOL = 2_000
N_REGRESSION = 200


def download(repo: str, filename: str) -> Path:
    return Path(hf_hub_download(repo_id=repo, filename=filename, repo_type="dataset"))


def normalise(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def balanced(rows: list[dict], n: int, rng: random.Random) -> list[dict]:
    """n rows, half sarcastic and half not, in shuffled order."""
    sarc = [r for r in rows if r["label"] == "sarcastic"]
    plain = [r for r in rows if r["label"] == "not_sarcastic"]
    if len(sarc) < n // 2 or len(plain) < n - n // 2:
        raise SystemExit("not enough rows for a balanced split")
    picked = sarc[: n // 2] + plain[: n - n // 2]
    rng.shuffle(picked)
    return picked


def build_sarcasm(rng: random.Random) -> None:
    table = pq.read_table(download(SARCASM_REPO, SARCASM_FILE)).to_pylist()
    print(f"sarcasm source rows: {len(table)}; columns: {sorted(table[0])}")

    seen: set[str] = set()
    rows: list[dict] = []
    for r in table:
        text = normalise(r["headline"])
        key = text.lower()
        if not text or key in seen:
            continue
        seen.add(key)
        rows.append(
            {"text": text, "label": "sarcastic" if int(r["is_sarcastic"]) == 1 else "not_sarcastic"}
        )
    print(f"unique headlines: {len(rows)}")

    rng.shuffle(rows)
    sarc = [r for r in rows if r["label"] == "sarcastic"]
    plain = [r for r in rows if r["label"] == "not_sarcastic"]

    # Carve disjoint blocks off the front of each class.
    def take(n: int) -> list[dict]:
        half = n // 2
        block = sarc[:half] + plain[: n - half]
        del sarc[:half]
        del plain[: n - half]
        rng.shuffle(block)
        return block

    test = take(N_TEST)
    public = take(N_PUBLIC)
    pool = take(N_POOL)

    for name, part in (("test", test), ("public", public), ("pool", pool)):
        for i, r in enumerate(part, 1):
            r["id"] = f"{name}-{i:04d}"

    texts = [{r["text"] for r in part} for part in (test, public, pool)]
    assert not (texts[0] & texts[1] or texts[0] & texts[2] or texts[1] & texts[2]), "splits overlap"

    write_jsonl(OUT / "hidden" / "test.jsonl", test)
    write_jsonl(OUT / "public_examples.jsonl", public)
    write_jsonl(OUT / "train_pool.jsonl", pool)
    print(f"wrote test={len(test)} public={len(public)} pool={len(pool)}")


def build_regression(rng: random.Random) -> None:
    table = pq.read_table(download(MMLU_REPO, MMLU_FILE)).to_pylist()
    print(f"mmlu source rows: {len(table)}; columns: {sorted(table[0])}")
    rng.shuffle(table)
    rows = []
    for i, r in enumerate(table[:N_REGRESSION], 1):
        rows.append(
            {
                "id": f"mmlu-{i:04d}",
                "subject": r["subject"],
                "question": normalise(r["question"]),
                "choices": [normalise(c) for c in r["choices"]],
                "answer": int(r["answer"]),
            }
        )
    write_jsonl(OUT / "regression.jsonl", rows)
    subjects = len({r["subject"] for r in rows})
    print(f"wrote regression={len(rows)} across {subjects} subjects")


def main() -> int:
    build_sarcasm(random.Random(SEED))
    build_regression(random.Random(SEED + 1))
    return 0


if __name__ == "__main__":
    sys.exit(main())

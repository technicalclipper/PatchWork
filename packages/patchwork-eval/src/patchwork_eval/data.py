"""Reading and writing datasets, and the test-set commitment hash."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Iterable


def read_jsonl(path: str | Path) -> list[dict]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path: str | Path, rows: Iterable[dict]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")


def commitment(test_set: bytes, salt: bytes) -> str:
    """sha256(test_set || salt) as hex: the `test_hash` stored on-chain."""
    if len(salt) != 32:
        raise ValueError("salt must be 32 bytes")
    return hashlib.sha256(test_set + salt).hexdigest()


def file_commitment(path: str | Path, salt: bytes) -> str:
    return commitment(Path(path).read_bytes(), salt)

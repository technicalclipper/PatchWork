"""Bounties the evaluator holds the hidden test set for.

The owner hands the evaluator the hidden test set and its salt (in step 8
this comes through the API; for now with `patchwork-evaluator register`).
Registration refuses a test set that doesn't match the `test_hash` the owner
committed on-chain, so the evaluator can't score against the wrong data.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path

from patchwork_eval.data import commitment


@dataclass
class Registration:
    bounty_id: int
    spec: str
    hidden_test: str
    salt: str
    #: Where the test set will be published when the bounty is revealed.
    test_uri: str | None = None


class CommitmentMismatch(Exception):
    pass


class Registry:
    def __init__(self, directory: Path):
        self.dir = directory

    def _path(self, bounty_id: int) -> Path:
        return self.dir / f"{bounty_id}.json"

    def get(self, bounty_id: int) -> Registration | None:
        p = self._path(bounty_id)
        if not p.exists():
            return None
        return Registration(**json.loads(p.read_text(encoding="utf-8")))

    def all(self) -> list[Registration]:
        if not self.dir.exists():
            return []
        regs = [Registration(**json.loads(p.read_text(encoding="utf-8"))) for p in self.dir.glob("*.json")]
        return sorted(regs, key=lambda r: r.bounty_id)

    def add(self, reg: Registration, onchain_test_hash: str) -> None:
        """Stores a registration after checking it against the on-chain commitment."""
        salt = bytes.fromhex(reg.salt)
        actual = commitment(Path(reg.hidden_test).read_bytes(), salt)
        if actual != onchain_test_hash.lower():
            raise CommitmentMismatch(
                f"sha256(test set || salt) is {actual}, but bounty #{reg.bounty_id} committed "
                f"{onchain_test_hash}. Wrong file or wrong salt."
            )
        self.dir.mkdir(parents=True, exist_ok=True)
        self._path(reg.bounty_id).write_text(json.dumps(asdict(reg), indent=2) + "\n", encoding="utf-8")

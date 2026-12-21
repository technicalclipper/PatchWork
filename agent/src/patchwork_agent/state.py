"""What the agent has done, kept on disk so a restart doesn't pay twice.

`.data/agent/state.json`:

    {"bounties": {"6": {"status": "ready", "run": "r_1a2b", "reason": "...",
                        "entry": {...}, "check": {...}, "adapter": "...", "updated": 1797865000}}}

Statuses: skipped, entering, entered, training, ready (self-check passed;
final when the agent does not submit), submitted, scored, won, lost, failed
(training or self-check failed), entry_failed.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

#: Nothing more to do.
FINAL = ("skipped", "ready", "failed", "won", "lost")
#: Submitted; waiting for the score and the result.
WAITING = ("submitted", "scored")


class State:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.data: dict[str, Any] = {"bounties": {}}
        if self.path.exists():
            self.data = json.loads(self.path.read_text(encoding="utf-8"))
            self.data.setdefault("bounties", {})

    def get(self, bounty_id: int) -> dict | None:
        return self.data["bounties"].get(str(bounty_id))

    def update(self, bounty_id: int, **fields: Any) -> dict:
        record = self.data["bounties"].setdefault(str(bounty_id), {})
        if "status" in fields and "reason" not in fields:
            record.pop("reason", None)  # a reason belongs to the status it explained
        record.update({k: v for k, v in fields.items() if v is not None})
        record["updated"] = int(time.time())
        self.save()
        return record

    def forget(self, bounty_id: int) -> None:
        self.data["bounties"].pop(str(bounty_id), None)
        self.save()

    def fees_since(self, since: int) -> float:
        """Entry fees (tokens) paid since a unix time."""
        total = 0.0
        for record in self.data["bounties"].values():
            entry = record.get("entry") or {}
            if entry.get("paid_at", 0) >= since:
                total += float(entry.get("fee", 0))
        return total

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.path)

"""Structured run events: the agent's live console.

Every step of the loop is reported as one event, for example

    {"t": "14:03:30", "run": "r_82", "type": "train", "epoch": 2, "of": 3,
     "progress": 0.76, "loss": 0.412, "eta_s": 540}

Types: think (decisions and why), act (downloads, data), train (progress),
eval (scores), chain (Stellar transactions), error, status. The same stream
drives the terminal output, a JSONL log and the web console. Anything that
looks like a secret is redacted before an event leaves `emit`.
"""

from __future__ import annotations

import json
import re
import secrets
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Protocol

from stellar_sdk import StrKey

EVENT_TYPES = ("think", "act", "train", "eval", "chain", "error", "status")

_TOKEN_PATTERNS = [
    re.compile(r"\bsk-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"\bhf_[A-Za-z0-9]{20,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}"),
]
_STELLAR_SEED = re.compile(r"\bS[A-Z2-7]{55}\b")


def scrub(text: str) -> str:
    """Replaces Stellar secret seeds and common API tokens with [redacted]."""
    text = _STELLAR_SEED.sub(
        lambda m: "[redacted]" if StrKey.is_valid_ed25519_secret_seed(m.group(0)) else m.group(0), text
    )
    for pattern in _TOKEN_PATTERNS:
        text = pattern.sub("[redacted]", text)
    return text


def _scrub_value(value: Any) -> Any:
    if isinstance(value, str):
        return scrub(value)
    if isinstance(value, list):
        return [_scrub_value(v) for v in value]
    if isinstance(value, dict):
        return {k: _scrub_value(v) for k, v in value.items()}
    return value


def new_run_id() -> str:
    return "r_" + secrets.token_hex(4)


class Sink(Protocol):
    def __call__(self, event: dict) -> None: ...


class Events:
    """Emits events to every sink. Sinks that fail are reported once and dropped."""

    def __init__(self, sinks: list[Sink] | None = None, run: str | None = None):
        self.sinks: list[Sink] = list(sinks or [])
        self.run = run

    def with_run(self, run: str | None) -> "Events":
        return Events(self.sinks, run)

    def emit(self, type: str, msg: str | None = None, **fields: Any) -> dict:
        if type not in EVENT_TYPES:
            raise ValueError(f"unknown event type {type!r}")
        event: dict[str, Any] = {"t": datetime.now(timezone.utc).strftime("%H:%M:%S"), "type": type}
        if self.run:
            event["run"] = self.run
        if msg is not None:
            event["msg"] = msg
        event.update({k: v for k, v in fields.items() if v is not None})
        event = _scrub_value(event)
        for sink in list(self.sinks):
            try:
                sink(event)
            except Exception as exc:  # a broken sink must never stop a run
                self.sinks.remove(sink)
                for other in self.sinks:
                    other({"t": event["t"], "type": "error", "msg": f"event sink failed and was removed: {exc}"})
        return event

    # Shorthands
    def think(self, msg: str, **f: Any) -> dict:
        return self.emit("think", msg, **f)

    def act(self, msg: str, **f: Any) -> dict:
        return self.emit("act", msg, **f)

    def chain(self, msg: str, **f: Any) -> dict:
        return self.emit("chain", msg, **f)

    def error(self, msg: str, **f: Any) -> dict:
        return self.emit("error", msg, **f)

    def status(self, msg: str, **f: Any) -> dict:
        return self.emit("status", msg, **f)


class JsonlSink:
    """Appends each event as one JSON line (the run's history on disk)."""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def __call__(self, event: dict) -> None:
        with open(self.path, "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps(event, ensure_ascii=False) + "\n")


_STYLES = {
    "think": "cyan",
    "act": "blue",
    "train": "magenta",
    "eval": "yellow",
    "chain": "green",
    "error": "bold red",
    "status": "white",
}


def format_event(event: dict) -> str:
    """One readable line for an event (used by the console sink)."""
    if event.get("msg"):
        text = event["msg"]
    elif event["type"] == "train":
        bits = [f"epoch {event['epoch']}/{event.get('of')}"] if "epoch" in event else []
        if "progress" in event:
            bits.append(f"{event['progress'] * 100:.0f}%")
        if "loss" in event:
            bits.append(f"loss {event['loss']:.3f}")
        if "pref" in event:
            bits.append(f"prefers right {event['pref'] * 100:.0f}%")
        if "candidate" in event:
            bits.append(f"{event['candidate']}: {event.get('score', 0) / 100:.1f}% (best {event.get('best', 0) / 100:.1f}%)")
        if "eta_s" in event:
            bits.append(f"eta {int(event['eta_s'])}s")
        text = "  ".join(bits)
    elif event["type"] == "eval":
        text = f"{event.get('set')}: {event.get('score', 0) / 100:.2f}%"
        if "target" in event:
            text += f" (target {event['target'] / 100:.2f}%)"
        if event.get("base") is not None:
            text += (
                f" (base {event['base'] / 100:.2f}%, drop {event.get('drop', 0) / 100:.2f}%,"
                f" limit {event.get('limit', 0) / 100:.2f}%)"
            )
    else:
        rest = {k: v for k, v in event.items() if k not in ("t", "type", "run")}
        text = json.dumps(rest)
    return text


class ConsoleSink:
    """Prints events with coloured tags."""

    def __init__(self, print_fn: Callable[..., None] | None = None):
        if print_fn is None:
            from rich.console import Console

            console = Console(highlight=False, soft_wrap=True)
            print_fn = console.print
        self.print = print_fn

    def __call__(self, event: dict) -> None:
        style = _STYLES.get(event["type"], "white")
        tag = f"[{style}]{event['type']:<6}[/{style}]"
        self.print(f"[dim]{event['t']}[/dim] {tag} {_escape(format_event(event))}")


def _escape(text: str) -> str:
    return text.replace("[", r"\[")


class Throttle:
    """Lets an event through at most every `seconds` (progress events)."""

    def __init__(self, seconds: float):
        self.seconds = seconds
        self.last = 0.0

    def ready(self, force: bool = False) -> bool:
        now = time.monotonic()
        if force or now - self.last >= self.seconds:
            self.last = now
            return True
        return False

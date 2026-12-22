"""The agent loop.

    poll API → filter by rules → estimate cost vs reward → pay x402 entry
    → download → run strategy → self-check → (beats target?) seal + upload
    + submit_fix → wait for score → record result

Each bounty gets a run id and a stream of events (see events.py). Decisions
and results are kept in state.json, so a restart resumes a paid entry instead
of paying again.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .api import Api, ApiError
from .events import Events, new_run_id
from .hardware import Gpu, hf_model_id, model_params_b
from .job import JobFiles, JobResult, run_job
from .rules import Decision, Rules, decide
from .state import FINAL, WAITING, State
from .strategy import Strategy, pick_strategy
from .submit import Submitted

DAY = 24 * 3600


@dataclass
class Paid:
    """An entry made by the agent: x402 for paid bounties, `enter` for free ones."""

    fee: float
    entry_tx: str
    payment_tx: str | None = None


class EntryRefused(Exception):
    pass


@dataclass
class Assessment:
    bounty: dict
    spec: dict | None
    files: JobFiles | None
    strategy: Strategy | None
    model_id: str
    params_b: float | None
    decision: Decision


class Agent:
    def __init__(
        self,
        api: Api,
        address: str,
        strategies: list[Strategy],
        rules: Rules,
        state: State,
        events: Events,
        work_dir: str | Path,
        gpu: Gpu | None,
        *,
        pay: Callable[[dict], Paid],
        level: Callable[[], int] = lambda: 0,
        train: Callable[..., JobResult] = run_job,
        params_b: Callable[[str], float | None] = model_params_b,
        ask: Callable[[str], bool] | None = None,
        device: str | None = None,
        submit: Callable[[int, Path, Path, Events], Submitted] | None = None,
    ):
        self.api = api
        self.address = address
        self.strategies = strategies
        self.rules = rules
        self.state = state
        self.events = events
        self.work_dir = Path(work_dir)
        self.gpu = gpu
        self.pay = pay
        self.level = level
        self.train = train
        self.params_b = params_b
        self.ask = ask
        self.device = device
        #: Seals, uploads and submits a ready fix. None: stop at "ready".
        self.submit = submit

    # -- loop ----------------------------------------------------------------

    def tick(self) -> int:
        """Follows submitted fixes, then looks at every open bounty once. Returns how many it acted on."""
        acted = self.follow()
        for bounty in self.api.bounties("open"):
            record = self.state.get(bounty["id"])
            if record and record.get("status") in FINAL + WAITING and not self._unsubmitted(record):
                continue
            self.take(bounty["id"])
            acted += 1
        return acted

    def run(self, poll_seconds: float = 30, stop: Callable[[], bool] = lambda: False) -> None:
        self.events.status(f"Agent {self.address[:8]}… online, polling every {poll_seconds:g}s")
        while not stop():
            try:
                self.tick()
            except ApiError as e:
                self.events.error(str(e))
            deadline = time.monotonic() + poll_seconds
            while time.monotonic() < deadline and not stop():
                time.sleep(0.5)

    def wait_for_result(self, bounty_id: int, poll_seconds: float = 10, timeout: float = 3600) -> dict:
        """Follows one submitted fix until it is won or lost (or the timeout). Returns its record."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            record = self.state.get(bounty_id) or {}
            if record.get("status") not in WAITING:
                return record
            try:
                self.follow()
            except ApiError as e:
                self.events.error(str(e))
            time.sleep(poll_seconds)
        return self.state.get(bounty_id) or {}

    # -- one bounty ------------------------------------------------------------

    def take(self, bounty_id: int) -> dict:
        """Decides on one bounty and, if it is worth it, enters, trains and self-checks.

        Returns the bounty's state record.
        """
        record = self.state.get(bounty_id) or {}
        run = record.get("run") or new_run_id()
        ev = self.events.with_run(run)
        try:
            return self._take(bounty_id, run, record, ev)
        except EntryRefused as e:
            ev.error(f"Entry to bounty #{bounty_id} refused: {e}")
            return self.state.update(bounty_id, status="entry_failed", run=run, reason=str(e))
        except Exception as e:
            ev.error(f"Bounty #{bounty_id} failed: {type(e).__name__}: {e}")
            status = "failed" if record.get("status") in ("entered", "training") or self._entered(record) else "error"
            return self.state.update(bounty_id, status=status, run=run, reason=f"{type(e).__name__}: {e}")

    def assess(self, bounty_id: int, ev: Events) -> Assessment:
        """Reads the bounty, downloads its public data and decides. Pays nothing."""
        bounty = self.api.bounty(bounty_id)
        ev.status(f"Bounty #{bounty_id}: {bounty.get('title') or 'untitled'}", bounty=bounty_id)
        spec = bounty.get("spec")
        now = int(bounty.get("now") or self.api.ledger_time())
        files = self._download(bounty_id, spec, ev) if spec and bounty.get("status") == "open" else None
        strategy = pick_strategy(self.strategies, spec) if spec else None
        model_id = hf_model_id(bounty["modelUri"])
        params_b = self.params_b(model_id)
        decision = decide(
            bounty,
            spec if files is not None else None,
            strategy,
            self.rules,
            self.gpu,
            params_b,
            _count_lines(files.train_pool) if files else 0,
            now,
            level=self.level(),
            fees_today=self.state.fees_since(int(time.time()) - DAY),
        )
        return Assessment(bounty, spec, files, strategy, model_id, params_b, decision)

    def _unsubmitted(self, record: dict) -> bool:
        """A ready fix that was never submitted (the agent stopped in between)."""
        return self.submit is not None and record.get("status") == "ready" and bool(record.get("fix") or record.get("adapter"))

    def _submit(self, bounty_id: int, run: str, fix_dir: Path, ev: Events) -> dict:
        sub = self.submit(bounty_id, fix_dir, self.work_dir / "runs" / run, ev)
        return self.state.update(
            bounty_id,
            status="submitted",
            run=run,
            submission={"id": sub.submission_id, "fix_hash": sub.fix_hash, "blob_uri": sub.blob_uri, "tx": sub.tx},
        )

    def _take(self, bounty_id: int, run: str, record: dict, ev: Events) -> dict:
        if self._unsubmitted(record):
            ev.think(f"Fix for bounty #{bounty_id} was ready but not submitted; submitting it now", bounty=bounty_id)
            return self._submit(bounty_id, run, Path(record.get("fix") or record["adapter"]), ev)
        a = self.assess(bounty_id, ev)
        bounty, spec, files, strategy, model_id, decision = a.bounty, a.spec, a.files, a.strategy, a.model_id, a.decision
        entered = self._entered(record) or any(e.get("agent") == self.address for e in bounty.get("entries", []))

        if not entered:
            ev.think(decision.message(str((spec or {}).get("task", "?")), a.params_b), bounty=bounty_id)
            if not decision.enter:
                return self.state.update(bounty_id, status="skipped", run=run, reason=decision.reason)
            if not self.rules.auto_enter:
                question = f"Pay {decision.entry_fee:g} to enter bounty #{bounty_id} for a {decision.reward:g} reward?"
                if self.ask is None or not self.ask(question):
                    ev.think("Not entering: entry not approved", bounty=bounty_id)
                    return self.state.update(bounty_id, status="skipped", run=run, reason="entry not approved")
            self.state.update(bounty_id, status="entering", run=run)
            paid = self.pay(bounty)
            entry = {"fee": paid.fee, "entry_tx": paid.entry_tx, "payment_tx": paid.payment_tx, "paid_at": int(time.time())}
            if paid.payment_tx:
                ev.chain(f"x402 entry fee paid: {paid.fee:g}", amount=paid.fee, tx=paid.payment_tx, bounty=bounty_id)
            ev.chain(f"Entered bounty #{bounty_id}", tx=paid.entry_tx, bounty=bounty_id)
            self.state.update(bounty_id, status="entered", run=run, entry=entry)
        else:
            ev.think(f"Already entered bounty #{bounty_id}; continuing without paying again", bounty=bounty_id)
            if strategy is None or files is None:
                return self.state.update(bounty_id, status="failed", run=run, reason="entered, but no strategy or data to train with")

        # Train with the bounty's on-chain model and limits, not the spec's copies.
        job_spec = {**spec, "model": {**spec.get("model", {}), "base": model_id}}
        self.state.update(bounty_id, status="training", run=run, strategy=strategy.name)
        result = self.train(
            job_spec,
            files,
            strategy,
            self.work_dir / "runs" / run,
            ev,
            target_bps=int(bounty["targetScore"]),
            max_regression_bps=int(bounty["maxRegression"]),
            device=self.device,
        )
        check = result.check.to_dict()
        if not result.check.passes:
            return self.state.update(bounty_id, status="failed", run=run, check=check, reason="self-check below target")
        ev.status(
            f"Fix for bounty #{bounty_id} is ready: estimate {result.check.estimate_bps / 100:.2f}%"
            f" vs target {int(bounty['targetScore']) / 100:.2f}%",
            bounty=bounty_id,
        )
        self.state.update(bounty_id, status="ready", run=run, check=check, fix=str(result.fix_dir))
        if self.submit is None:
            return self.state.get(bounty_id)
        return self._submit(bounty_id, run, result.fix_dir, ev)

    # -- after submitting ------------------------------------------------------

    def follow(self) -> int:
        """Reports scores and results for submitted fixes. Returns how many changed."""
        changed = 0
        for key, record in list(self.state.data["bounties"].items()):
            if record.get("status") in WAITING and self._follow(int(key), record):
                changed += 1
        return changed

    def _follow(self, bounty_id: int, record: dict) -> bool:
        ev = self.events.with_run(record.get("run"))
        sub_id = (record.get("submission") or {}).get("id")
        bounty = self.api.bounty(bounty_id)
        mine = next((s for s in bounty.get("submissions", []) if s["id"] == sub_id), None)
        if mine is None:
            return False
        changed = False
        if mine.get("score") is not None and record["status"] == "submitted":
            target = int(bounty["targetScore"])
            ev.emit(
                "eval",
                set="hidden",
                score=int(mine["score"]),
                target=target,
                regression=mine.get("regression"),
                eligible=mine.get("eligible"),
                bounty=bounty_id,
            )
            verdict = "eligible to win" if mine.get("eligible") else "not eligible"
            ev.chain(
                f"Evaluator scored submission #{sub_id}: {int(mine['score']) / 100:.2f}% ({verdict})",
                bounty=bounty_id,
                submission=sub_id,
            )
            self.state.update(bounty_id, status="scored", score=int(mine["score"]), eligible=bool(mine.get("eligible")))
            changed = True
        if bounty.get("status") in ("settled", "refunded"):
            won = bounty.get("winner") == sub_id and bounty.get("status") == "settled"
            if won:
                reward = int(bounty["reward"]) / 10**7
                ev.chain(f"Won bounty #{bounty_id}: paid {reward:g}", bounty=bounty_id, reward=reward)
            else:
                ev.status(f"Bounty #{bounty_id} {bounty['status']}; this fix did not win", bounty=bounty_id)
            self.state.update(bounty_id, status="won" if won else "lost")
            changed = True
        return changed

    @staticmethod
    def _entered(record: dict) -> bool:
        return bool(record.get("entry"))

    def _download(self, bounty_id: int, spec: dict, ev: Events) -> JobFiles | None:
        data = spec.get("data") or {}
        if not data.get("train_pool"):
            ev.think("The spec has no training pool; nothing to train on", bounty=bounty_id)
            return None
        folder = self.work_dir / "bounties" / str(bounty_id)
        paths: dict[str, Path] = {}
        for name in ("train_pool", "public_examples", "regression"):
            ref = data.get(name)
            if ref:
                paths[name] = self.api.download(ref, folder / f"{name}.jsonl")
        ev.act(
            "Downloaded public data: " + ", ".join(f"{n} ({_count_lines(p)} rows)" for n, p in paths.items()),
            bounty=bounty_id,
        )
        return JobFiles(paths["train_pool"], paths.get("public_examples"), paths.get("regression"))


def _count_lines(path: Path) -> int:
    with open(path, encoding="utf-8") as f:
        return sum(1 for line in f if line.strip())


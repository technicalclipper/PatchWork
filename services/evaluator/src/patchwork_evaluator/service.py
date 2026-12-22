"""The evaluator's job, one bounty at a time.

    score    every unscored submission: open it, score it, post_score
    settle   after the deadline, once all are scored: re-seal the winning
             fix key to the owner and call settle (or settle with no key,
             which refunds the owner when nothing was eligible)
    reveal   publish the test set location and salt for audit

`tick` does whichever of these is due, so `run` is just `tick` in a loop.
"""

from __future__ import annotations

import dataclasses
import json
import logging
import time
from pathlib import Path
from typing import Callable, Protocol

from patchwork_seal import FixError, open_key, seal_key

from .chain import Bounty, ContractError, Submission
from .registry import CommitmentMismatch, Registration, Registry
from .storage import fetch_blob, resolve_local

log = logging.getLogger("patchwork.evaluator")

MAX_BPS = 10_000
#: Posted for a fix that can't be opened or loaded: lowest score, worst
#: regression, so it is never clean and never eligible.
REJECTED = (0, MAX_BPS)


class Contract(Protocol):
    address: str

    def get_bounty(self, bounty_id: int) -> Bounty: ...
    def submissions(self, bounty: Bounty) -> list[Submission]: ...
    def latest_ledger_time(self) -> int: ...
    def post_score(self, bounty_id: int, submission_id: int, score: int, regression: int) -> str: ...
    def settle(self, bounty_id: int, owner_key: bytes | None) -> str: ...
    def get_reveal(self, bounty_id: int) -> dict | None: ...
    def reveal(self, bounty_id: int, test_uri: str, salt: bytes) -> str: ...

    def bounty_count(self) -> int: ...


@dataclasses.dataclass
class Outcome:
    """What a call did, for logs and the CLI."""

    bounty_id: int
    action: str
    detail: dict

    def __str__(self) -> str:
        return f"#{self.bounty_id} {self.action}: {json.dumps(self.detail)}"


#: What a published score report shows. All of it is on-chain or public already.
PUBLIC_REPORT_FIELDS = (
    "bounty_id", "submission_id", "agent", "fix_hash", "kind", "tx",
    "score_bps", "regression_bps", "base_regression_bps", "patched_regression_bps",
    "clean", "eligible", "test_total", "regression_total", "rejected",
    "public_base_bps", "public_patched_bps", "examples",
)


class Evaluator:
    def __init__(
        self,
        contract: Contract,
        registry: Registry,
        x25519_secret: bytes,
        storage_dir: Path,
        work_dir: Path,
        score_fix: Callable[[Registration, Bounty, bytes, str], dict],
        root: Path,
    ):
        """`score_fix(registration, bounty, archive, fix_hash)` returns a report
        dict with at least `score_bps` and `regression_bps`."""
        self.contract = contract
        self.registry = registry
        self.secret = x25519_secret
        self.storage_dir = storage_dir
        self.reports_dir = work_dir / "reports"
        self.score_fix = score_fix
        self.root = root
        #: Bounties discovery looked at and will not register.
        self._skipped: set[int] = set()

    # -- scoring -----------------------------------------------------------

    def score_pending(self, bounty_id: int) -> list[Outcome]:
        reg = self._registration(bounty_id)
        bounty = self.contract.get_bounty(bounty_id)
        if bounty.status not in ("Open", "Scoring"):
            return []
        outcomes = []
        for sub in self.contract.submissions(bounty):
            if sub.score is not None:
                continue
            outcomes.append(self._score_one(reg, bounty, sub))
        return outcomes

    def _score_one(self, reg: Registration, bounty: Bounty, sub: Submission) -> Outcome:
        from .scoring import open_submission

        report = self._load_report(bounty.id, sub.id)
        if report is not None and report.get("fix_hash") == sub.fix_hash:
            # Scored before but not posted (e.g. the network call failed).
            log.info("bounty %s submission %s: reusing saved score", bounty.id, sub.id)
        else:
            try:
                blob = fetch_blob(sub.blob_uri, self.storage_dir)
                archive = open_submission(blob, sub.sealed_key, sub.fix_hash, self.secret)
                report = self.score_fix(reg, bounty, archive, sub.fix_hash)
            except FixError as e:
                log.warning("bounty %s submission %s rejected: %s", bounty.id, sub.id, e)
                report = {"rejected": str(e)}
            report = {**report, "fix_hash": sub.fix_hash, "bounty_id": bounty.id,
                      "submission_id": sub.id, "agent": sub.agent}
            self._save_report(bounty.id, sub.id, report)

        if "rejected" in report:
            score, regression = REJECTED
        else:
            score, regression = report["score_bps"], report["regression_bps"]
        tx = self.contract.post_score(bounty.id, sub.id, score, regression)
        self._save_report(bounty.id, sub.id, {**report, "tx": tx})
        self.publish_report(bounty.id, sub.id)
        return Outcome(bounty.id, "scored", {"submission": sub.id, "score": score, "regression": regression, "tx": tx})

    def publish_report(self, bounty_id: int, submission_id: int) -> Path | None:
        """Writes the public part of a posted score report where the API serves
        it (reports/<bounty>-<submission>.json under STORAGE_DIR): the scores
        that are on-chain anyway, and base vs fixed answers on the public
        examples. Nothing about the hidden test set beyond its totals."""
        report = self._load_report(bounty_id, submission_id)
        if not report or "tx" not in report:
            return None
        public = {k: report[k] for k in PUBLIC_REPORT_FIELDS if k in report}
        path = self.storage_dir / "reports" / f"{bounty_id}-{submission_id}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(public, indent=2) + "\n", encoding="utf-8")
        return path

    def rescore_for_report(self, bounty_id: int) -> list[Outcome]:
        """Re-scores already-posted submissions to add the public before/after
        answers to their reports (for fixes scored before reports had them).
        Checks the new score matches the on-chain one; posts nothing."""
        from .scoring import open_submission

        reg = self._registration(bounty_id)
        bounty = self.contract.get_bounty(bounty_id)
        outcomes = []
        for sub in self.contract.submissions(bounty):
            report = self._load_report(bounty.id, sub.id)
            if sub.score is None or report is None or "rejected" in report:
                continue
            if not report.get("examples"):
                blob = fetch_blob(sub.blob_uri, self.storage_dir)
                archive = open_submission(blob, sub.sealed_key, sub.fix_hash, self.secret)
                fresh = self.score_fix(reg, bounty, archive, sub.fix_hash)
                if fresh["score_bps"] != sub.score:
                    raise RuntimeError(
                        f"submission {sub.id}: re-scored {fresh['score_bps']} but the chain has {sub.score}"
                    )
                report = {**fresh, **{k: v for k, v in report.items() if k not in fresh}}
                self._save_report(bounty.id, sub.id, report)
            path = self.publish_report(bounty.id, sub.id)
            outcomes.append(Outcome(bounty.id, "report-published", {"submission": sub.id, "path": str(path)}))
        return outcomes

    def _load_report(self, bounty_id: int, submission_id: int) -> dict | None:
        path = self.reports_dir / f"{bounty_id}-{submission_id}.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None

    def _save_report(self, bounty_id: int, submission_id: int, report: dict) -> None:
        self.reports_dir.mkdir(parents=True, exist_ok=True)
        path = self.reports_dir / f"{bounty_id}-{submission_id}.json"
        path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    # -- settlement --------------------------------------------------------

    def settle(self, bounty_id: int) -> Outcome:
        bounty = self.contract.get_bounty(bounty_id)
        if bounty.status in ("Settled", "Refunded"):
            return Outcome(bounty_id, "already-finished", {"status": bounty.status})
        now = self.contract.latest_ledger_time()
        if now < bounty.deadline:
            return Outcome(bounty_id, "waiting", {"seconds_left": bounty.deadline - now})
        if bounty.scored_count < bounty.submission_count:
            return Outcome(bounty_id, "unscored", {"left": bounty.submission_count - bounty.scored_count})

        if bounty.leader is None:
            tx = self.contract.settle(bounty_id, None)
            return Outcome(bounty_id, "refunded", {"tx": tx})

        winner = next(s for s in self.contract.submissions(bounty) if s.id == bounty.leader)
        # The fix key, re-sealed so only the owner can open it.
        owner_key = seal_key(open_key(winner.sealed_key, self.secret), bounty.owner_pubkey)
        tx = self.contract.settle(bounty_id, owner_key)
        return Outcome(
            bounty_id,
            "settled",
            {"winner": winner.id, "agent": winner.agent, "score": bounty.leader_score, "tx": tx},
        )

    def reveal(self, bounty_id: int) -> Outcome:
        reg = self._registration(bounty_id)
        if self.contract.get_reveal(bounty_id) is not None:
            return Outcome(bounty_id, "already-revealed", {})
        if not reg.test_uri:
            return Outcome(bounty_id, "no-test-uri", {})
        if reg.test_uri.startswith("patchwork://reveals/"):
            # Publish the test set where the API serves it, so anyone can
            # check sha256(test set || salt) against the on-chain hash.
            target = resolve_local(reg.test_uri, self.storage_dir)
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((self.root / reg.hidden_test).read_bytes())
        tx = self.contract.reveal(bounty_id, reg.test_uri, bytes.fromhex(reg.salt))
        return Outcome(bounty_id, "revealed", {"test_uri": reg.test_uri, "tx": tx})

    # -- discovery ---------------------------------------------------------

    def discover(self) -> list[Outcome]:
        """Registers new bounties whose owner sealed the hidden test set to
        this evaluator (bounties created in the web app).

        The spec's `hidden_test.sealed` points to an upload sealed to the
        evaluator's X25519 key: 32 bytes of salt, then the test set. The
        test set is checked against the on-chain commitment before the
        bounty is registered. Bounties without one (registered by hand with
        `register`) or that fail a check are skipped and not retried.
        """
        outcomes: list[Outcome] = []
        count = self.contract.bounty_count()
        for bounty_id in range(1, count + 1):
            if bounty_id in self._skipped or self.registry.get(bounty_id) is not None:
                continue
            try:
                outcome = self._discover_one(bounty_id)
            except (ContractError, RuntimeError, OSError) as e:
                # Network trouble: try again next tick.
                log.warning("bounty %s: could not check for a sealed test set: %s", bounty_id, e)
                continue
            if outcome.action != "registered":
                self._skipped.add(bounty_id)
            outcomes.append(outcome)
        return outcomes

    def _discover_one(self, bounty_id: int) -> Outcome:
        from nacl.exceptions import CryptoError
        from nacl.public import PrivateKey, SealedBox
        from patchwork_eval.tasks import get_task

        bounty = self.contract.get_bounty(bounty_id)
        if bounty.status != "Open":
            return Outcome(bounty_id, "not-open", {"status": bounty.status})
        try:
            spec = json.loads(fetch_blob(bounty.spec_uri, self.storage_dir))
        except (FixError, ValueError) as e:
            return Outcome(bounty_id, "no-spec", {"error": str(e)})
        sealed_uri = (spec.get("hidden_test") or {}).get("sealed")
        if not sealed_uri:
            return Outcome(bounty_id, "not-sealed-to-us", {})
        try:
            get_task(spec["task"])
        except (KeyError, ValueError) as e:
            return Outcome(bounty_id, "unsupported-task", {"error": str(e)})
        if spec.get("deliverable", "lora_adapter") not in ("lora_adapter", "config_patch", "any"):
            return Outcome(bounty_id, "unsupported-deliverable", {"deliverable": spec.get("deliverable")})
        if spec.get("model", {}).get("base") != bounty.model_uri.removeprefix("hf://"):
            return Outcome(bounty_id, "model-mismatch", {"spec": spec.get("model"), "chain": bounty.model_uri})
        try:
            payload = SealedBox(PrivateKey(self.secret)).decrypt(fetch_blob(sealed_uri, self.storage_dir))
        except (CryptoError, FixError) as e:
            return Outcome(bounty_id, "cannot-open-test-set", {"error": str(e)})
        if len(payload) <= 32:
            return Outcome(bounty_id, "cannot-open-test-set", {"error": "sealed test set is empty"})
        salt, test = payload[:32], payload[32:]

        # Keep local copies the scorer reads: the test set, and the spec with
        # its stored data files resolved to local paths.
        work = self.reports_dir.parent
        tests_dir, specs_dir = work / "tests", work / "specs"
        tests_dir.mkdir(parents=True, exist_ok=True)
        specs_dir.mkdir(parents=True, exist_ok=True)
        test_path = tests_dir / f"{bounty_id}.jsonl"
        test_path.write_bytes(test)
        local_spec = dict(spec)
        local_spec["data"] = {
            k: (str(resolve_local(v, self.storage_dir)) if isinstance(v, str) and v.startswith("patchwork://") else v)
            for k, v in (spec.get("data") or {}).items()
        }
        spec_path = specs_dir / f"{bounty_id}.json"
        spec_path.write_text(json.dumps(local_spec, indent=2) + "\n", encoding="utf-8")

        import hashlib

        reg = Registration(
            bounty_id=bounty_id,
            spec=str(spec_path.resolve()),
            hidden_test=str(test_path.resolve()),
            salt=salt.hex(),
            test_uri=f"patchwork://reveals/{hashlib.sha256(test).hexdigest()}.jsonl",
        )
        try:
            self.registry.add(reg, bounty.test_hash)
        except CommitmentMismatch as e:
            test_path.unlink(missing_ok=True)
            return Outcome(bounty_id, "commitment-mismatch", {"error": str(e)})
        return Outcome(bounty_id, "registered", {"examples": test.count(b"\n"), "test_uri": reg.test_uri})

    # -- loop --------------------------------------------------------------

    def tick(self) -> list[Outcome]:
        """One pass over every registered bounty."""
        outcomes: list[Outcome] = []
        try:
            outcomes += self.discover()
        except (ContractError, RuntimeError, OSError) as e:
            log.warning("discovery failed: %s", e)
        for reg in self.registry.all():
            try:
                bounty = self.contract.get_bounty(reg.bounty_id)
                if bounty.status in ("Open", "Scoring"):
                    outcomes += self.score_pending(reg.bounty_id)
                    if bounty.status == "Scoring":
                        outcomes.append(self.settle(reg.bounty_id))
                bounty = self.contract.get_bounty(reg.bounty_id)
                if bounty.status in ("Settled", "Refunded"):
                    out = self.reveal(reg.bounty_id)
                    if out.action == "revealed":
                        outcomes.append(out)
            except (ContractError, RuntimeError, OSError) as e:
                log.error("bounty %s: %s", reg.bounty_id, e)
                outcomes.append(Outcome(reg.bounty_id, "error", {"error": str(e)}))
        return outcomes

    def run(self, interval: float = 15.0) -> None:
        log.info("evaluator %s watching %d bounties", self.contract.address, len(self.registry.all()))
        while True:
            try:
                for out in self.tick():
                    if out.action not in ("waiting",):
                        log.info("%s", out)
            except Exception:  # a network hiccup must not stop the evaluator; try again next tick
                log.exception("tick failed; retrying in %ss", interval)
            time.sleep(interval)

    def _registration(self, bounty_id: int) -> Registration:
        reg = self.registry.get(bounty_id)
        if reg is None:
            raise SystemExit(f"bounty #{bounty_id} is not registered with this evaluator")
        return reg


def gpu_scorer(root: Path, work_dir: Path, device: str | None):
    """The real `score_fix`: one Scorer per base model, kept loaded."""
    from .scoring import BountyData, Scorer

    scorers: dict[str, Scorer] = {}

    def score_fix(reg: Registration, bounty: Bounty, archive: bytes, fix_hash: str) -> dict:
        data = BountyData.from_files(root / reg.spec, root / reg.hidden_test, root)
        # The chain's target and regression limit are the ones that count.
        data = dataclasses.replace(
            data, target_bps=bounty.target_score, max_regression_bps=bounty.max_regression
        )
        expected = bounty.model_uri.removeprefix("hf://")
        if expected != data.base_model:
            # The owner's setup is wrong, not the agent's fix: don't post a score.
            raise RuntimeError(f"spec model {data.base_model} differs from on-chain model {bounty.model_uri}")
        if data.base_model not in scorers:
            scorers[data.base_model] = Scorer(data.base_model, device=device)
        return scorers[data.base_model].score_fix(data, archive, fix_hash, work_dir).to_dict()

    return score_fix

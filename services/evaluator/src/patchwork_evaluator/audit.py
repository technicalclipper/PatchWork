"""Audit a finished bounty from public data. Anyone can run it.

Everything comes from the chain or from published files; nothing from the
evaluator's own records:

1. The bounty is finished and its hidden test set is revealed.
2. sha256(revealed test set || salt) equals the `test_hash` committed when the
   bounty was created, so the owner could not change the test afterwards.
3. The test set has the size the spec announced, and none of its examples
   appear in the public examples or the training pool.
4. The winner is who the contract's rule picks from the posted scores:
   the highest eligible score, the earlier submission on a tie.
5. The base model's score on the revealed test set (recomputed here).
6. With the owner's key: the winning fix opens, matches its on-chain hash,
   and re-scoring it gives exactly the on-chain score and regression.

Scoring is deterministic (float32, next-token choice), so step 6 must match
to the basis point.
"""

from __future__ import annotations

import json
import shutil
import tempfile
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path

from patchwork_eval.data import commitment
from patchwork_eval.tasks import get_task

ROOT = Path(__file__).resolve().parents[4]
#: Where repo-relative paths in the demo bounties' specs are published.
REPO_RAW = "https://raw.githubusercontent.com/technicalclipper/PatchWork/main"
MAX_FILE_BYTES = 256 * 1024 * 1024


@dataclass
class Check:
    name: str
    #: True passed, False failed, None not checked (with the reason in detail).
    ok: bool | None
    detail: str


@dataclass
class AuditReport:
    bounty_id: int
    status: str
    checks: list[Check] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return all(c.ok is not False for c in self.checks)

    def add(self, name: str, ok: bool | None, detail: str) -> bool | None:
        self.checks.append(Check(name, ok, detail))
        return ok

    def to_dict(self) -> dict:
        return {"bounty_id": self.bounty_id, "status": self.status, "passed": self.passed, "checks": [asdict(c) for c in self.checks]}


def public_url(uri: str, api_url: str) -> str | None:
    """Where anyone can download a file the chain or a spec points to."""
    if uri.startswith("patchwork://"):
        return f"{api_url.rstrip('/')}/files/{uri.removeprefix('patchwork://')}"
    if uri.startswith("https://github.com/") and "/blob/" in uri:
        owner_repo, rest = uri.removeprefix("https://github.com/").split("/blob/", 1)
        return f"https://raw.githubusercontent.com/{owner_repo}/{rest}"
    if uri.startswith("https://"):
        return uri
    if "://" not in uri and not uri.startswith("/") and ".." not in uri.split("/"):
        return f"{REPO_RAW}/{uri}"
    return None


def fetch(uri: str, api_url: str) -> bytes:
    """A published file. Repo-relative paths are read from this checkout when present."""
    if "://" not in uri and (ROOT / uri).is_file() and ".." not in Path(uri).parts:
        return (ROOT / uri).read_bytes()
    url = public_url(uri, api_url)
    if not url:
        raise ValueError(f"no public address for {uri!r}")
    with urllib.request.urlopen(url, timeout=120) as resp:  # noqa: S310 (https or the API)
        data = resp.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise ValueError(f"{uri} is too large")
    return data


def jsonl(data: bytes) -> list[dict]:
    return [json.loads(line) for line in data.decode("utf-8").splitlines() if line.strip()]


def example_key(ex: dict) -> str:
    """What makes two examples the same, for the leak check: the input text."""
    text = ex.get("text") or ex.get("question") or json.dumps(ex, sort_keys=True)
    return " ".join(str(text).lower().split())


def expected_winner(submissions, target_score: int, max_regression: int) -> int | None:
    """The contract's rule: highest eligible score; on a tie, the earlier submission."""
    best = None
    for s in submissions:
        if s.score is None or s.regression is None:
            continue
        if s.regression > max_regression or s.score < target_score:
            continue
        if best is None or s.score > best.score or (s.score == best.score and s.id < best.id):
            best = s
    return best.id if best else None


def audit(
    contract,
    bounty_id: int,
    api_url: str,
    owner_secret: bytes | None = None,
    device: str | None = None,
    work_dir: Path | None = None,
    rescore: bool = True,
    log=print,
) -> AuditReport:
    bounty = contract.get_bounty(bounty_id)
    report = AuditReport(bounty_id, bounty.status)
    if bounty.status not in ("Settled", "Refunded"):
        report.add("finished", False, f"the bounty is {bounty.status}; audits run after settlement or refund")
        return report
    report.add("finished", True, f"{bounty.status}, {bounty.scored_count} of {bounty.submission_count} fixes scored")

    reveal = contract.get_reveal(bounty_id)
    if not reveal:
        report.add("revealed", False, "the test set and salt have not been revealed yet")
        return report
    salt = bytes(reveal["salt"])
    log(f"downloading the revealed test set from {reveal['test_uri']}")
    test_bytes = fetch(reveal["test_uri"], api_url)
    report.add("revealed", True, f"{reveal['test_uri']} ({len(test_bytes):,} bytes), salt {salt.hex()[:12]}…")

    actual = commitment(test_bytes, salt)
    if not report.add(
        "commitment",
        actual == bounty.test_hash.lower(),
        f"sha256(test set ‖ salt) = {actual[:16]}…, on-chain test_hash {bounty.test_hash[:16]}…",
    ):
        return report

    spec = json.loads(fetch(bounty.spec_uri, api_url))
    task = get_task(spec["task"])
    test = jsonl(test_bytes)
    announced = (spec.get("hidden_test") or {}).get("examples")
    if announced is not None:
        report.add("size", len(test) == int(announced), f"{len(test)} examples, the spec announced {announced}")
    try:
        for ex in test:
            task.gold(ex)
            task.prompt(ex)
        report.add("valid", True, f"every example is a valid {task.name} example")
    except (KeyError, ValueError, TypeError) as e:
        report.add("valid", False, f"an example is not a valid {task.name} example: {e}")

    data = spec.get("data") or {}
    public = {name: jsonl(fetch(data[name], api_url)) for name in ("public_examples", "train_pool") if data.get(name)}
    hidden_keys = {example_key(ex) for ex in test}
    leaks = {name: sum(example_key(ex) in hidden_keys for ex in rows) for name, rows in public.items()}
    report.add(
        "no-leak",
        not any(leaks.values()),
        ", ".join(f"{n} of {len(public[name])} {name.replace('_', ' ')} are in the test set" for name, n in leaks.items())
        or "no public data to compare",
    )

    submissions = contract.submissions(bounty)
    expected = expected_winner(submissions, bounty.target_score, bounty.max_regression)
    winner = next((s for s in submissions if s.id == bounty.winner), None)
    if bounty.status == "Settled":
        report.add(
            "winner",
            expected == bounty.winner,
            f"the rule picks fix #{expected}, the contract paid fix #{bounty.winner}"
            + (f" ({winner.score / 100:.2f}%, target {bounty.target_score / 100:.2f}%)" if winner and winner.score is not None else ""),
        )
        report.add("key-released", bounty.owner_key is not None, "the winning fix's key was sealed to the owner at settlement")
    else:
        report.add("winner", expected is None, "refunded, and no fix was eligible" if expected is None else f"refunded, but fix #{expected} was eligible")

    if not rescore:
        report.add("rescore", None, "skipped (--no-rescore)")
        return report

    from .scoring import BountyData, Scorer, open_submission

    regression = jsonl(fetch(data["regression"], api_url))
    data_obj = BountyData(
        base_model=spec["model"]["base"],
        task=task,
        target_bps=bounty.target_score,
        max_regression_bps=bounty.max_regression,
        hidden_test=test,
        regression=regression,
        deliverable=spec.get("deliverable", "lora_adapter"),
    )
    log(f"loading {data_obj.base_model} (float32, as the evaluator)")
    scorer = Scorer(data_obj.base_model, device=device)
    base = scorer.base_score(task, test)
    baseline = (spec.get("baseline") or {}).get("hidden_test_bps")
    report.add(
        "base-score",
        None if baseline is None else base == int(baseline),
        f"the base model scores {base / 100:.2f}% on the revealed test set"
        + ("" if baseline is None else f"; the spec said {int(baseline) / 100:.2f}%"),
    )

    if winner is None:
        report.add("rescore", None, "no winning fix to re-score")
        return report
    if owner_secret is None or bounty.owner_key is None:
        report.add("rescore", None, "only the owner can open the winning fix: pass --owner-key to re-score it")
        return report
    log(f"opening fix #{winner.id} with the owner key and re-scoring it")
    try:
        blob = fetch(winner.blob_uri, api_url)
        archive = open_submission(blob, bounty.owner_key, winner.fix_hash, owner_secret)
    except Exception as e:  # noqa: BLE001 (any failure to open is the finding)
        report.add("rescore", False, f"the winning fix could not be opened: {e}")
        return report
    tmp = Path(tempfile.mkdtemp(prefix="audit-", dir=work_dir))
    try:
        again = scorer.score_fix(data_obj, archive, winner.fix_hash, tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    report.add(
        "rescore",
        again.score_bps == winner.score and again.regression_bps == winner.regression,
        f"re-scored {again.score_bps / 100:.2f}% with regression {again.regression_bps / 100:+.2f}%; "
        f"on-chain {winner.score / 100:.2f}% and {winner.regression / 100:+.2f}%",
    )
    return report

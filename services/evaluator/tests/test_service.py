import dataclasses
import hashlib
import json

import pytest

from patchwork_evaluator.chain import Bounty, Submission
from patchwork_evaluator.registry import CommitmentMismatch, Registration, Registry
from patchwork_evaluator.service import REJECTED, Evaluator
from patchwork_seal import generate_keypair, open_fix, seal_adapter

SALT = bytes(range(32))


class FakeContract:
    address = "GEVALUATOR"

    def __init__(self, bounty: Bounty, subs: list[Submission], now: int):
        self.bounty, self.subs, self.now = bounty, subs, now
        self.calls: list[tuple] = []
        self.revealed = None

    def get_bounty(self, bounty_id):
        b = dataclasses.replace(self.bounty)
        if b.status == "Open" and self.now >= b.deadline:
            b.status = "Scoring"
        return b

    def submissions(self, bounty):
        return list(self.subs)

    def latest_ledger_time(self):
        return self.now

    def post_score(self, bounty_id, sub_id, score, regression):
        self.calls.append(("post_score", sub_id, score, regression))
        sub = next(s for s in self.subs if s.id == sub_id)
        sub.score, sub.regression = score, regression
        sub.clean = regression <= self.bounty.max_regression
        sub.eligible = sub.clean and score >= self.bounty.target_score
        self.bounty.scored_count += 1
        if sub.eligible and (self.bounty.leader is None or score > self.bounty.leader_score):
            self.bounty.leader, self.bounty.leader_score = sub_id, score
        return f"tx-score-{sub_id}"

    def settle(self, bounty_id, owner_key):
        self.calls.append(("settle", owner_key))
        self.bounty.status = "Settled" if self.bounty.leader else "Refunded"
        self.bounty.owner_key = owner_key
        return "tx-settle"

    def get_reveal(self, bounty_id):
        return self.revealed

    def reveal(self, bounty_id, test_uri, salt):
        self.revealed = {"test_uri": test_uri, "salt": salt}
        self.calls.append(("reveal", test_uri, salt))
        return "tx-reveal"


def make_bounty(owner_pk: bytes, **kw) -> Bounty:
    base = dict(
        id=1, owner="GOWNER", reward=100, entry_fee=0, target_score=8000, max_regression=200,
        test_hash="00" * 32, model_uri="hf://m", spec_uri="s", min_level=0, deadline=1000,
        owner_pubkey=owner_pk, created_at=0, status="Open", entry_count=0, submission_count=0,
        scored_count=0, leader=None, leader_score=0, winner=None, owner_key=None,
    )
    base.update(kw)
    return Bounty(**base)


@pytest.fixture
def world(tmp_path):
    eval_sk, eval_pk = generate_keypair()
    owner_sk, owner_pk = generate_keypair()
    storage = tmp_path / "storage"
    (storage / "fixes").mkdir(parents=True)

    def submit(sub_id: int, weights: bytes, sealed_to=eval_pk) -> Submission:
        d = tmp_path / f"adapter{sub_id}"
        d.mkdir()
        (d / "adapter_config.json").write_text(json.dumps({"peft_type": "LORA"}))
        (d / "adapter_model.safetensors").write_bytes(weights)
        fix = seal_adapter(d, sealed_to)
        (storage / "fixes" / f"{sub_id}.sealed").write_bytes(fix.blob)
        return Submission(
            bounty_id=1, id=sub_id, agent=f"GAGENT{sub_id}", fix_hash=fix.fix_hash,
            blob_uri=f"patchwork://fixes/{sub_id}.sealed", sealed_key=fix.sealed_key,
            submitted_at=0, score=None, regression=None, clean=False, eligible=False,
        )

    registry = Registry(tmp_path / "work" / "bounties")
    hidden = tmp_path / "test.jsonl"
    hidden.write_text('{"id": "t1"}\n')
    test_hash = hashlib.sha256(hidden.read_bytes() + SALT).hexdigest()
    registry.add(Registration(1, "spec.json", str(hidden), SALT.hex(), "patchwork://reveal/test.jsonl"), test_hash)

    # Fake scorer: the score is written in the weights file, e.g. b"9000,-30".
    def score_fix(reg, bounty, archive, fix_hash):
        import io, zipfile
        score, regression = zipfile.ZipFile(io.BytesIO(archive)).read("adapter_model.safetensors").split(b",")
        return {"score_bps": int(score), "regression_bps": int(regression)}

    def evaluator(contract):
        return Evaluator(contract, registry, eval_sk, storage, tmp_path / "work", score_fix, tmp_path)

    return dict(submit=submit, evaluator=evaluator, owner_pk=owner_pk, owner_sk=owner_sk,
                registry=registry, hidden=hidden, other_pk=generate_keypair()[1])


def test_scores_settles_and_owner_can_open_the_fix(world):
    subs = [world["submit"](1, b"7000,0"), world["submit"](2, b"9100,-30"), world["submit"](3, b"9500,500")]
    bounty = make_bounty(world["owner_pk"], submission_count=3)
    chain = FakeContract(bounty, subs, now=500)
    ev = world["evaluator"](chain)

    ev.score_pending(1)
    assert [c[1:] for c in chain.calls] == [(1, 7000, 0), (2, 9100, -30), (3, 9500, 500)]
    assert bounty.leader == 2  # #3 scored higher but regressed too much

    assert ev.settle(1).action == "waiting"
    chain.now = 1000
    out = ev.settle(1)
    assert out.action == "settled" and out.detail["winner"] == 2

    owner_key = chain.calls[-1][1]
    blob = (ev.storage_dir / "fixes" / "2.sealed").read_bytes()
    archive, _ = open_fix(blob, owner_key, world["owner_sk"], subs[1].fix_hash)
    assert b"9100,-30" in archive

    assert ev.reveal(1).action == "revealed"
    assert chain.revealed["salt"] == SALT
    assert ev.reveal(1).action == "already-revealed"


def test_unopenable_fix_is_posted_as_rejected(world):
    subs = [world["submit"](1, b"9000,0", sealed_to=world["other_pk"])]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=0)
    world["evaluator"](chain).score_pending(1)
    assert chain.calls == [("post_score", 1, *REJECTED)]


def test_no_eligible_fix_settles_without_key(world):
    subs = [world["submit"](1, b"5000,0")]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=2000)
    ev = world["evaluator"](chain)
    ev.score_pending(1)
    assert ev.settle(1).action == "refunded"
    assert chain.calls[-1] == ("settle", None)


def test_settle_waits_for_unscored(world):
    subs = [world["submit"](1, b"9000,0")]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=2000)
    assert world["evaluator"](chain).settle(1).action == "unscored"


def test_tick_scores_then_settles_then_reveals(world):
    subs = [world["submit"](1, b"8800,10")]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=2000)
    actions = [o.action for o in world["evaluator"](chain).tick()]
    assert actions == ["scored", "settled", "revealed"]


def test_registry_refuses_wrong_salt(world, tmp_path):
    reg = Registration(2, "spec.json", str(world["hidden"]), ("11" * 32))
    right = hashlib.sha256(world["hidden"].read_bytes() + SALT).hexdigest()
    with pytest.raises(CommitmentMismatch):
        world["registry"].add(reg, right)
    assert world["registry"].get(2) is None


def test_score_is_reused_when_posting_failed(world):
    subs = [world["submit"](1, b"9000,0")]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=0)
    calls = []
    ev = world["evaluator"](chain)
    real = ev.score_fix
    ev.score_fix = lambda *a: calls.append(1) or real(*a)

    original_post = chain.post_score
    chain.post_score = lambda *a: (_ for _ in ()).throw(RuntimeError("network down"))
    with pytest.raises(RuntimeError):
        ev.score_pending(1)
    chain.post_score = original_post
    ev.score_pending(1)

    assert calls == [1]  # scored once, posted on the retry
    assert chain.calls == [("post_score", 1, 9000, 0)]

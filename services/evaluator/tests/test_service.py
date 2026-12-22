import dataclasses
import hashlib
import json

import pytest
from pathlib import Path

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

    def bounty_count(self):
        return self.bounty.id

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


def test_posted_scores_are_published_without_private_fields(world):
    subs = [world["submit"](1, b"9000,-50")]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=500)
    ev = world["evaluator"](chain)
    # A scorer report with private working fields next to the public ones.
    real = ev.score_fix
    ev.score_fix = lambda *a: {**real(*a), "examples": [{"id": "p1", "base": "yes", "patched": "no"}],
                               "seconds": 3.1, "adapter_base_model": "x", "secret_note": "never published"}
    ev.score_pending(1)
    published = json.loads((ev.storage_dir / "reports" / "1-1.json").read_text())
    assert published["score_bps"] == 9000 and published["tx"] and published["examples"][0]["patched"] == "no"
    assert "secret_note" not in published and "seconds" not in published


def test_rescore_for_report_checks_the_chain_score(world):
    subs = [world["submit"](1, b"9000,-50")]
    chain = FakeContract(make_bounty(world["owner_pk"], submission_count=1), subs, now=500)
    ev = world["evaluator"](chain)
    ev.score_pending(1)  # an old-style report: no examples
    real = ev.score_fix
    ev.score_fix = lambda *a: {**real(*a), "examples": [{"id": "p1"}]}
    out = ev.rescore_for_report(1)
    assert out[0].action == "report-published"
    assert json.loads((ev.storage_dir / "reports" / "1-1.json").read_text())["examples"] == [{"id": "p1"}]
    assert len(chain.calls) == 1  # nothing new posted

    ev2 = world["evaluator"](chain)
    (ev2.reports_dir / "1-1.json").write_text(json.dumps({"score_bps": 9000, "tx": "t"}))
    ev2.score_fix = lambda *a: {"score_bps": 8000, "regression_bps": 0, "examples": [{"id": "p1"}]}
    with pytest.raises(RuntimeError, match="chain has 9000"):
        ev2.rescore_for_report(1)


def test_compare_lists_base_and_fixed_answers():
    from patchwork_eval.score import Result
    from patchwork_eval.tasks import SARCASM

    from patchwork_evaluator.scoring import compare

    examples = [{"id": "a", "text": "area man wins", "label": "sarcastic"}, {"id": "b", "text": "rates rise", "label": "not_sarcastic"}]
    base = Result("sarcasm", 2, 1, 5000, [{"gold": 0, "pred": 0}, {"gold": 1, "pred": 0}])
    fixed = Result("sarcasm", 2, 2, 10000, [{"gold": 0, "pred": 0}, {"gold": 1, "pred": 1}])
    rows = compare(SARCASM, examples, base, fixed)
    assert rows[1] == {"id": "b", "input": "rates rise", "answer": "no", "base": "yes", "patched": "no"}


def test_discovers_a_bounty_sealed_to_the_evaluator(world, tmp_path):
    from nacl.public import PublicKey, SealedBox

    ev = world["evaluator"](None)
    storage = ev.storage_dir
    test = b'{"id": "h1", "text": "area man", "label": "sarcastic"}\n'
    salt = bytes(range(32))
    from patchwork_seal.crypto import public_key
    sealed = SealedBox(PublicKey(public_key(ev.secret))).encrypt(salt + test)
    (storage / "test-sets").mkdir(parents=True)
    (storage / "test-sets" / "t.sealed").write_bytes(sealed)
    (storage / "examples").mkdir(parents=True)
    (storage / "examples" / "pub.jsonl").write_text('{"id": "p1", "text": "x", "label": "sarcastic"}\n')
    spec = {"title": "Web bounty", "task": "sarcasm", "model": {"base": "Qwen/Qwen2.5-0.5B-Instruct"},
            "target_score_bps": 8000, "max_regression_bps": 200,
            "data": {"public_examples": "patchwork://examples/pub.jsonl", "regression": "demo/bounty/regression.jsonl"},
            "hidden_test": {"sealed": "patchwork://test-sets/t.sealed"}}
    (storage / "specs").mkdir(parents=True)
    (storage / "specs" / "s.json").write_text(json.dumps(spec))

    good = make_bounty(world["owner_pk"], id=2, spec_uri="patchwork://specs/s.json",
                       model_uri="hf://Qwen/Qwen2.5-0.5B-Instruct",
                       test_hash=hashlib.sha256(test + salt).hexdigest())
    wrong = dataclasses.replace(good, id=3, test_hash="00" * 32)
    other = dataclasses.replace(good, id=4, spec_uri="patchwork://specs/missing.json")

    class Chain(FakeContract):
        def __init__(self):
            super().__init__(good, [], now=0)
            self.bounties = {1: make_bounty(world["owner_pk"]), 2: good, 3: wrong, 4: other}

        def bounty_count(self):
            return 4

        def get_bounty(self, bounty_id):
            return self.bounties[bounty_id]

    ev.contract = Chain()
    out = {o.bounty_id: o.action for o in ev.discover()}
    # 1 is registered already (the world fixture), 2 opens and matches.
    assert out == {2: "registered", 3: "commitment-mismatch", 4: "no-spec"}
    reg = world["registry"].get(2)
    assert reg.salt == salt.hex() and Path(reg.hidden_test).read_bytes() == test
    local_spec = json.loads(Path(reg.spec).read_text())
    assert local_spec["data"]["public_examples"] == str(storage / "examples" / "pub.jsonl")
    assert ev.discover() == []  # skipped ones are not retried

    # On reveal, the test set is published where the API serves it.
    ev.contract.revealed = None
    ev.contract.get_reveal = lambda bounty_id: None
    ev.contract.reveal = lambda bounty_id, uri, s: "tx"
    assert ev.reveal(2).action == "revealed"
    assert (storage / "reveals" / f"{hashlib.sha256(test).hexdigest()}.jsonl").read_bytes() == test

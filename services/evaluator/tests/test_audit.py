"""The audit's checks, against a fake chain and the real demo files (no model)."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import pytest

from patchwork_eval.data import commitment
from patchwork_evaluator.audit import audit, example_key, expected_winner, public_url
from patchwork_evaluator.chain import Bounty, Submission

ROOT = Path(__file__).resolve().parents[3]
TEST = "demo/bounty/hidden/test.jsonl"
SALT = bytes(range(32))
API = "http://api.test"


def sub(id_: int, score: int | None, regression: int | None) -> Submission:
    return Submission(1, id_, "GA", "00" * 32, "patchwork://fixes/x", b"", 0, score, regression, False, False)


class FakeChain:
    def __init__(self, bounty: Bounty, subs: list[Submission], reveal: dict | None):
        self.bounty, self.subs, self.reveal = bounty, subs, reveal

    def get_bounty(self, _id):
        return self.bounty

    def get_reveal(self, _id):
        return self.reveal

    def submissions(self, _bounty):
        return self.subs


def bounty(**over) -> Bounty:
    b = Bounty(
        id=1, owner="GO", reward=10, entry_fee=0, target_score=8000, max_regression=200,
        test_hash=commitment((ROOT / TEST).read_bytes(), SALT), model_uri="hf://x", spec_uri="demo/bounty/spec.json",
        min_level=0, deadline=0, owner_pubkey=b"", created_at=0, status="Settled", entry_count=2,
        submission_count=2, scored_count=2, leader=2, leader_score=9000, winner=2, owner_key=b"k",
    )
    return replace(b, **over)


SUBS = [sub(1, 7000, 0), sub(2, 9000, 100)]
REVEAL = {"test_uri": TEST, "salt": SALT}


def run(chain) -> dict[str, bool | None]:
    report = audit(chain, 1, API, rescore=False, log=lambda *_: None)
    return {c.name: c.ok for c in report.checks}


def test_clean_settled_bounty_passes():
    checks = run(FakeChain(bounty(), SUBS, REVEAL))
    assert checks == {
        "finished": True, "revealed": True, "commitment": True, "valid": True,
        "no-leak": True, "winner": True, "key-released": True, "rescore": None,
    }


def test_changed_test_set_fails_the_commitment_and_stops():
    checks = run(FakeChain(bounty(test_hash="ab" * 32), SUBS, REVEAL))
    assert checks["commitment"] is False
    assert "winner" not in checks


def test_wrong_winner_and_unfinished_or_unrevealed_bounties_fail():
    assert run(FakeChain(bounty(winner=1), SUBS, REVEAL))["winner"] is False
    assert run(FakeChain(bounty(), SUBS, None)) == {"finished": True, "revealed": False}
    assert run(FakeChain(bounty(status="Open"), SUBS, REVEAL)) == {"finished": False}


def test_refund_with_an_eligible_fix_fails():
    assert run(FakeChain(bounty(status="Refunded", winner=None), SUBS, REVEAL))["winner"] is False
    assert run(FakeChain(bounty(status="Refunded", winner=None), SUBS[:1], REVEAL))["winner"] is True


def test_winner_rule_matches_the_contract():
    subs = [sub(1, 9000, 300), sub(2, 8500, 0), sub(3, 8500, -50), sub(4, None, None)]
    assert expected_winner(subs, 8000, 200) == 2  # #1 regressed too much; #2 beats #3 on the tie
    assert expected_winner(subs, 9000, 200) is None


def test_leak_key_ignores_case_and_spacing():
    assert example_key({"text": "Area  Man\twins"}) == example_key({"text": "area man wins"})


@pytest.mark.parametrize(
    ("uri", "url"),
    [
        ("patchwork://reveals/4.jsonl", "http://api.test/files/reveals/4.jsonl"),
        ("https://github.com/o/r/blob/main/a/b.jsonl", "https://raw.githubusercontent.com/o/r/main/a/b.jsonl"),
        ("demo/bounty/spec.json", "https://raw.githubusercontent.com/technicalclipper/PatchWork/main/demo/bounty/spec.json"),
        ("../etc/passwd", None),
        ("file:///etc/passwd", None),
    ],
)
def test_public_url(uri, url):
    assert public_url(uri, API) == url


def test_a_test_set_of_the_wrong_size_fails(monkeypatch):
    import patchwork_evaluator.audit as mod

    real = mod.fetch

    def fetch(uri, api_url):
        data = real(uri, api_url)
        if uri.endswith("spec.json"):
            spec = json.loads(data)
            spec["hidden_test"] = {"examples": 301}
            return json.dumps(spec).encode()
        return data

    monkeypatch.setattr(mod, "fetch", fetch)
    assert run(FakeChain(bounty(), SUBS, REVEAL))["size"] is False

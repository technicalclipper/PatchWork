"""The agent loop against a fake API, payer and trainer: no chain, no GPU."""

from pathlib import Path

import pytest

from patchwork_agent.api import Api, ApiError
from patchwork_agent.events import Events
from patchwork_agent.hardware import Gpu
from patchwork_agent.job import JobResult
from patchwork_agent.loop import Agent, EntryRefused, Paid
from patchwork_agent.rules import Rules
from patchwork_agent.selfcheck import SelfCheck
from patchwork_agent.state import State
from patchwork_agent.strategy import load_strategy

AGENT = "GCRBUAEJ7GZP72C5EXBU4ZQXVJO4HHMMV3KKNXKWWVPNUUQKHZC5CAVJ"
NOW = 1_797_000_000
SPEC = {
    "title": "Sarcasm",
    "task": "sarcasm",
    "deliverable": "lora_adapter",
    "model": {"base": "Qwen/Qwen2.5-0.5B-Instruct"},
    "target_score_bps": 8000,
    "max_regression_bps": 200,
    "data": {"train_pool": "demo/bounty/train_pool.jsonl", "public_examples": "demo/bounty/public_examples.jsonl"},
}


class FakeApi(Api):
    def __init__(self, bounties):
        super().__init__("http://api.test")
        self.items = {b["id"]: b for b in bounties}
        self.downloads = []

    def bounties(self, status="open", limit=100):
        return [b for b in self.items.values() if b["status"] == status]

    def bounty(self, bounty_id):
        if bounty_id not in self.items:
            raise ApiError("no bounty", 404)
        return self.items[bounty_id]

    def ledger_time(self):
        return NOW

    def download(self, ref, dest, max_bytes=0):
        self.downloads.append(ref)
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text('{"id": 1, "text": "a", "label": "sarcastic"}\n' * 1000)
        return dest


def bounty(id=6, **over):
    b = {
        "id": id,
        "title": "Sarcasm",
        "status": "open",
        "reward": "100000000",
        "entryFee": "5000000",
        "minLevel": 0,
        "deadline": NOW + 3600,
        "targetScore": 8500,
        "maxRegression": 100,
        "modelUri": "hf://Qwen/Qwen2.5-0.5B-Instruct",
        "spec": SPEC,
        "entries": [],
        "now": NOW,
    }
    b.update(over)
    return b


class Harness:
    def __init__(self, tmp_path, bounties, passes=True, rules=None, pay_error=None):
        self.api = FakeApi(bounties)
        self.events = []
        self.paid = []
        self.trained = []
        self.passes = passes
        self.pay_error = pay_error
        self.agent = Agent(
            self.api,
            AGENT,
            [load_strategy("strategies/label-lora-sft.yaml")],
            rules or Rules(),
            State(tmp_path / "state.json"),
            Events([self.events.append]),
            tmp_path,
            Gpu("Test GPU", 6.0),
            pay=self.pay,
            train=self.train,
            params_b=lambda model_id: 0.5,
        )

    def pay(self, b):
        if self.pay_error:
            raise EntryRefused(self.pay_error)
        self.paid.append(b["id"])
        return Paid(fee=0.5, entry_tx="e" * 64, payment_tx="p" * 64)

    def train(self, spec, files, strategy, work_dir, events, target_bps, max_regression_bps, device=None):
        self.trained.append({"spec": spec, "target": target_bps, "limit": max_regression_bps, "work": work_dir})
        score = 9000 if self.passes else 6000
        check = SelfCheck(target_bps, max_regression_bps, {"heldout": score, "public": score}, 4600, 4650)
        return JobResult(Path(work_dir) / "adapter", check, 1.0, Path(work_dir) / "report.json")

    def types(self):
        return [e["type"] for e in self.events]


def test_enters_trains_and_marks_the_fix_ready(tmp_path):
    h = Harness(tmp_path, [bounty()])
    assert h.agent.tick() == 1
    record = h.agent.state.get(6)
    assert record["status"] == "ready" and record["entry"]["payment_tx"] == "p" * 64
    assert h.paid == [6]
    # Trains against the on-chain target and limit, not the spec's.
    assert h.trained[0]["target"] == 8500 and h.trained[0]["limit"] == 100
    assert h.trained[0]["spec"]["model"]["base"] == "Qwen/Qwen2.5-0.5B-Instruct"
    assert {"think", "chain", "status", "act"} <= set(h.types())
    chain = [e for e in h.events if e["type"] == "chain"]
    assert chain[0]["tx"] == "p" * 64 and chain[1]["tx"] == "e" * 64
    assert all(e.get("run") == record["run"] for e in h.events)


def test_a_finished_bounty_is_not_taken_again(tmp_path):
    h = Harness(tmp_path, [bounty()])
    h.agent.tick()
    assert h.agent.tick() == 0
    assert h.paid == [6] and len(h.trained) == 1


def test_skips_without_paying_and_says_why(tmp_path):
    h = Harness(tmp_path, [bounty(entryFee="30000000")])
    h.agent.tick()
    assert h.paid == [] and h.trained == []
    record = h.agent.state.get(6)
    assert record["status"] == "skipped" and "above my limit" in record["reason"]
    assert any(e["type"] == "think" and e["msg"].startswith("Skipping") for e in h.events)


def test_failed_self_check_is_not_ready(tmp_path):
    h = Harness(tmp_path, [bounty()], passes=False)
    h.agent.tick()
    assert h.agent.state.get(6)["status"] == "failed"


def test_refused_entry_is_recorded_and_nothing_trains(tmp_path):
    h = Harness(tmp_path, [bounty()], pay_error="HTTP 409: AlreadyEntered")
    h.agent.tick()
    record = h.agent.state.get(6)
    assert record["status"] == "entry_failed" and "AlreadyEntered" in record["reason"]
    assert h.trained == [] and h.types()[-1] == "error"


def test_resumes_a_paid_entry_after_a_crash_without_paying_again(tmp_path):
    h = Harness(tmp_path, [bounty()])
    h.agent.state.update(6, status="training", run="r_old", entry={"fee": 0.5, "entry_tx": "e", "paid_at": 1})
    h.agent.tick()
    assert h.paid == [] and h.agent.state.get(6)["status"] == "ready"
    assert all(e.get("run") == "r_old" for e in h.events)


def test_already_entered_on_chain_is_not_paid_twice(tmp_path):
    h = Harness(tmp_path, [bounty(entries=[{"agent": AGENT}])])
    h.agent.tick()
    assert h.paid == [] and h.agent.state.get(6)["status"] == "ready"


def test_asks_before_paying_when_auto_enter_is_off(tmp_path):
    h = Harness(tmp_path, [bounty(), bounty(id=7)], rules=Rules(auto_enter=False))
    answers = iter([False, True])
    h.agent.ask = lambda question: next(answers)
    h.agent.tick()
    assert h.agent.state.get(6)["status"] == "skipped" and h.paid == [7]


def test_daily_fee_limit_counts_earlier_entries(tmp_path):
    h = Harness(tmp_path, [bounty(), bounty(id=7)], rules=Rules(max_daily_fees=0.75))
    h.agent.tick()
    assert h.paid == [6]
    assert "daily limit" in h.agent.state.get(7)["reason"]


def test_api_file_urls():
    api = Api("http://api.test/")
    assert api.file_url("patchwork://examples/abc.jsonl") == "http://api.test/files/examples/abc.jsonl"
    assert api.file_url("demo/bounty/train_pool.jsonl") == "http://api.test/files/demo/bounty/train_pool.jsonl"
    assert api.file_url("https://x.test/a.jsonl") == "https://x.test/a.jsonl"
    with pytest.raises(ApiError):
        api.file_url("demo/../.env")


def test_state_drops_an_old_reason_when_the_status_changes(tmp_path):
    state = State(tmp_path / "s.json")
    state.update(1, status="error", reason="RPC timeout")
    state.update(1, status="ready")
    assert "reason" not in state.get(1)
    assert State(tmp_path / "s.json").get(1)["status"] == "ready"


def test_retry_rides_out_rpc_failures_but_not_forever(monkeypatch):
    from stellar_sdk.exceptions import ConnectionError

    from patchwork_agent import chain

    monkeypatch.setattr(chain.time, "sleep", lambda s: None)
    calls = []

    def flaky():
        calls.append(1)
        if len(calls) < 3:
            raise ConnectionError("reset")
        return "ok"

    assert chain.retry(flaky) == "ok" and len(calls) == 3
    with pytest.raises(ConnectionError):
        chain.retry(lambda: (_ for _ in ()).throw(ConnectionError("down")), attempts=2)


def submitter(calls):
    from patchwork_agent.submit import Submitted

    def submit(bounty_id, adapter, run_dir, events):
        calls.append(bounty_id)
        events.chain(f"Fix sealed and submitted: submission #1", bounty=bounty_id, submission=1)
        return Submitted(bounty_id, 1, "f" * 64, "patchwork://fixes/x.sealed", "s" * 64, 100)

    return submit


def test_submits_a_ready_fix_then_follows_it_to_a_win(tmp_path):
    h = Harness(tmp_path, [bounty()])
    calls = []
    h.agent.submit = submitter(calls)
    h.agent.tick()
    record = h.agent.state.get(6)
    assert calls == [6] and record["status"] == "submitted" and record["submission"]["id"] == 1

    # Nothing new on-chain: no change.
    assert h.agent.follow() == 0
    # The evaluator posts the score.
    h.api.items[6]["submissions"] = [{"id": 1, "agent": AGENT, "score": 9000, "regression": 0, "eligible": True}]
    assert h.agent.follow() == 1
    assert h.agent.state.get(6)["status"] == "scored"
    hidden = [e for e in h.events if e["type"] == "eval" and e.get("set") == "hidden"]
    assert hidden[0]["score"] == 9000 and hidden[0]["target"] == 8500
    # Settlement names it the winner.
    h.api.items[6].update(status="settled", winner=1)
    h.agent.follow()
    assert h.agent.state.get(6)["status"] == "won"
    assert any(e["type"] == "chain" and e["msg"].startswith("Won bounty #6") for e in h.events)
    assert h.agent.tick() == 0  # finished


def test_a_refunded_bounty_is_lost(tmp_path):
    h = Harness(tmp_path, [bounty()])
    h.agent.submit = submitter([])
    h.agent.tick()
    h.api.items[6].update(status="refunded", winner=None, submissions=[{"id": 1, "score": 6000, "eligible": False}])
    h.agent.follow()
    assert h.agent.state.get(6)["status"] == "lost"


def test_a_ready_fix_left_unsubmitted_is_submitted_on_restart(tmp_path):
    h = Harness(tmp_path, [bounty()])
    h.agent.tick()  # no submitter: stops at ready
    assert h.agent.state.get(6)["status"] == "ready" and len(h.trained) == 1
    calls = []
    h.agent.submit = submitter(calls)
    h.agent.tick()
    assert calls == [6] and len(h.trained) == 1 and h.paid == [6]
    assert h.agent.state.get(6)["status"] == "submitted"

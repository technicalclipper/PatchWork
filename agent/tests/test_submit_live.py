"""Sealing and submitting, the live stream and the dashboard model: no network."""

import base64
import json
import time

import pytest
from patchwork_seal.crypto import generate_keypair
from patchwork_seal.sealed import open_fix
from stellar_sdk import Keypair

from patchwork_agent.api import Api, ApiError
from patchwork_agent.dashboard import DashboardModel
from patchwork_agent.events import Events
from patchwork_agent.live import LiveSink
from patchwork_agent.submit import seal_and_submit, sign_message, upload, upload_message

AGENT = Keypair.random()


def test_upload_message_matches_the_api():
    # services/api/src/auth.ts: patchwork:upload:<kind>:<sha256>:<size>:<bountyId or 0>
    assert upload_message("fix", "ab" * 32, 10, 7) == f"patchwork:upload:fix:{'ab' * 32}:10:7"
    assert upload_message("spec", "cd" * 32, 5, None).endswith(":5:0")


def test_signatures_are_sep53():
    sig = sign_message(AGENT, "patchwork:live:x:y")
    AGENT.verify_message("patchwork:live:x:y", base64.b64decode(sig))  # raises if wrong


class FakeResponse:
    def __init__(self, status, body=None):
        self.status_code = status
        self._body = body or {}
        self.text = json.dumps(self._body)

    def json(self):
        return self._body


class FakeHttp:
    def __init__(self, exists=False, status=201):
        self.exists = exists
        self.status = status
        self.posts = []
        self.puts = []

    def post(self, url, json, timeout):
        self.posts.append(json)
        if self.status != 201:
            return FakeResponse(self.status, {"error": "test-0 has not entered bounty 7"})
        body = {"uri": f"patchwork://fixes/{json['sha256']}.sealed", "exists": self.exists}
        if not self.exists:
            body["uploadUrl"] = "http://api.test/uploads/tok"
        return FakeResponse(200 if self.exists else 201, body)

    def put(self, url, data, timeout):
        self.puts.append((url, data))
        return FakeResponse(201)


def test_upload_signs_the_request_and_puts_the_bytes():
    http = FakeHttp()
    uri = upload(Api("http://api.test", session=http), AGENT, "fix", b"sealed bytes", 7)
    body = http.posts[0]
    assert body["address"] == AGENT.public_key and body["bountyId"] == 7 and body["size"] == 12
    message = upload_message("fix", body["sha256"], 12, 7)
    AGENT.verify_message(message, base64.b64decode(body["signature"]))
    assert http.puts == [("http://api.test/uploads/tok", b"sealed bytes")]
    assert uri == f"patchwork://fixes/{body['sha256']}.sealed"


def test_upload_skips_bytes_already_stored_and_reports_refusals():
    http = FakeHttp(exists=True)
    upload(Api("http://api.test", session=http), AGENT, "fix", b"x", 7)
    assert http.puts == []
    with pytest.raises(ApiError, match="has not entered"):
        upload(Api("http://api.test", session=FakeHttp(status=403)), AGENT, "fix", b"x", 7)


def test_seal_and_submit_seals_to_the_evaluator(tmp_path):
    adapter = tmp_path / "adapter"
    adapter.mkdir()
    (adapter / "adapter_config.json").write_text('{"r": 16}')
    (adapter / "adapter_model.safetensors").write_bytes(b"\0" * 64)
    secret, public = generate_keypair()

    class Chain:
        def submit_fix(self, bounty_id, fix_hash, blob_uri, sealed_key):
            self.args = (bounty_id, fix_hash, blob_uri, sealed_key)
            return "t" * 64, 3

    chain, http, seen = Chain(), FakeHttp(), []
    sub = seal_and_submit(adapter, 7, public.hex(), Api("http://api.test", session=http), chain, AGENT, Events([seen.append]), tmp_path)
    assert sub.submission_id == 3 and sub.tx == "t" * 64
    bounty_id, fix_hash, blob_uri, sealed_key = chain.args
    # The evaluator can open exactly what was uploaded, and it matches the on-chain hash.
    archive, _ = open_fix(http.puts[0][1], sealed_key, secret, fix_hash)
    assert archive and blob_uri.startswith("patchwork://fixes/")
    # The fix key stays in the run folder and never in an event.
    fix_key = json.loads((tmp_path / "fix.json").read_text())["fix_key"]
    assert fix_key not in json.dumps(seen)
    assert seen[-1]["type"] == "chain" and seen[-1]["submission"] == 3


class FakeWs:
    def __init__(self, server, fail_after=None):
        self.server = server
        self.fail_after = fail_after
        self.inbox = [json.dumps({"type": "challenge", "nonce": "n1", "message": f"patchwork:live:{AGENT.public_key}:n1"})]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def recv(self, timeout=None):
        return self.inbox.pop(0)

    def send(self, text):
        data = json.loads(text)
        if "signature" in data:
            message = f"patchwork:live:{AGENT.public_key}:n1"
            AGENT.verify_message(message, base64.b64decode(data["signature"]))
            self.inbox.append(json.dumps({"type": "ready", "viewers": 2}))
            return
        if self.fail_after is not None and len(self.server.received) >= self.fail_after:
            raise ConnectionError("dropped")
        self.server.received.append(data)


class FakeServer:
    def __init__(self, fail_first=False):
        self.received = []
        self.connections = 0
        self.fail_first = fail_first

    def connect(self, url):
        self.connections += 1
        return FakeWs(self, fail_after=1 if self.fail_first and self.connections == 1 else None)


def wait_until(cond, timeout=5.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


def test_live_sink_authenticates_and_streams_in_order():
    server = FakeServer()
    sink = LiveSink("ws://api.test/live/x/publish", AGENT, connect=server.connect)
    for i in range(5):
        sink({"type": "train", "step": i})
    assert wait_until(lambda: len(server.received) == 5)
    assert [e["step"] for e in server.received] == [0, 1, 2, 3, 4]
    assert sink.state == "live" and sink.viewers == 2
    sink.close()


def test_live_sink_reconnects_and_keeps_the_event_that_failed(monkeypatch):
    import patchwork_agent.live as live

    server = FakeServer(fail_first=True)
    sink = LiveSink("ws://api.test/live/x/publish", AGENT, connect=server.connect)
    sink._stop.wait = lambda s: False  # no backoff in tests
    for i in range(3):
        sink({"type": "act", "step": i})
    assert wait_until(lambda: len(server.received) == 3)
    assert server.connections == 2 and sorted(e["step"] for e in server.received) == [0, 1, 2]
    sink.close()


def test_live_sink_drops_the_oldest_when_full():
    class Never:
        def connect(self, url):
            raise ConnectionError("offline")

    sink = LiveSink("ws://x", AGENT, max_queue=3, connect=Never().connect)
    for i in range(5):
        sink({"type": "act", "step": i})
    assert sink.dropped == 2 and [sink.queue.get_nowait()["step"] for _ in range(3)] == [2, 3, 4]
    assert wait_until(lambda: sink.state.startswith("offline"))
    sink.close(timeout=0)


def test_dashboard_model_follows_a_run():
    m = DashboardModel()
    m.update({"type": "status", "run": "r_1", "msg": "Bounty #8: Sarcasm", "bounty": 8})
    assert m.stage == 0 and m.bounty == 8 and "[bold reverse] Find" in m.pipeline()
    m.update({"type": "chain", "run": "r_1", "msg": "x402 entry fee paid: 0.5"})
    assert m.stage == 1
    m.update({"type": "train", "run": "r_1", "epoch": 1, "of": 2, "progress": 0.5, "loss": 0.3, "eta_s": 20})
    assert m.stage == 2 and m.losses == [0.3] and "eta 20s" in m.train_line()
    m.update({"type": "act", "run": "r_1", "msg": "Self-check: scoring the fix"})
    m.update({"type": "eval", "run": "r_1", "set": "heldout", "score": 8700, "target": 8000})
    assert m.stage == 3 and "heldout 87.00%" in m.train_line()
    m.update({"type": "chain", "run": "r_1", "msg": "Fix sealed and submitted: submission #1"})
    assert m.stage == 4
    m.update({"type": "eval", "run": "r_1", "set": "hidden", "score": 9000, "target": 8000})
    assert m.stage == 5
    m.update({"type": "status", "run": "r_2", "msg": "Bounty #9: Next"})
    assert m.stage == 0 and m.losses == [] and m.scores == {}

from stellar_sdk import Keypair

from patchwork_agent.events import ConsoleSink, Events, JsonlSink, format_event, scrub


def test_emit_stamps_run_and_time_and_reaches_every_sink(tmp_path):
    seen = []
    events = Events([seen.append, JsonlSink(tmp_path / "e.jsonl")], run="r_1")
    events.emit("train", epoch=1, of=2, progress=0.5, loss=0.3, eta_s=10)
    assert seen[0]["run"] == "r_1" and seen[0]["type"] == "train" and len(seen[0]["t"]) == 8
    assert (tmp_path / "e.jsonl").read_text().count("\n") == 1


def test_unknown_type_is_refused():
    import pytest

    with pytest.raises(ValueError):
        Events([]).emit("debug", "x")


def test_secrets_never_leave_emit():
    secret = Keypair.random().secret
    seen = []
    Events([seen.append]).think(f"using {secret} and hf_abcdefghijklmnopqrstuvwx", note=["sk-" + "a" * 20])
    text = str(seen[0])
    assert secret not in text and "hf_abc" not in text and "sk-aaa" not in text
    assert text.count("[redacted]") == 3


def test_scrub_keeps_ordinary_text():
    assert scrub("bounty #6 entered by GCRBUAEJ") == "bounty #6 entered by GCRBUAEJ"


def test_a_failing_sink_is_dropped_and_reported():
    seen = []

    def broken(_):
        raise OSError("disk full")

    events = Events([broken, seen.append])
    events.status("one")
    events.status("two")
    assert [e["type"] for e in seen] == ["error", "status", "status"]


def test_format_event_lines():
    assert format_event({"type": "train", "epoch": 2, "of": 3, "progress": 0.76, "loss": 0.412, "eta_s": 540}) == (
        "epoch 2/3  76%  loss 0.412  eta 540s"
    )
    assert format_event({"type": "eval", "set": "heldout", "score": 8700, "target": 8000}) == (
        "heldout: 87.00% (target 80.00%)"
    )
    line = format_event({"type": "eval", "set": "regression", "score": 4650, "base": 4600, "drop": 0, "limit": 200})
    assert "base 46.00%" in line and "limit 2.00%" in line


def test_console_sink_escapes_markup():
    lines = []
    ConsoleSink(lines.append)({"t": "12:00:00", "type": "act", "msg": "list [1, 2]"})
    assert r"\[1, 2]" in lines[0]

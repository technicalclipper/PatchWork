import json

import pytest

from patchwork_eval.patch import ConfigPatch, PatchError, parse_patch
from patchwork_eval.tasks import MMLU, SARCASM

SHOT = {"id": "s1", "text": "Area man wins argument with toaster", "label": "sarcastic"}
EX = {"id": "e1", "text": "Senate passes budget", "label": "not_sarcastic"}


def raw(**fields):
    return json.dumps({"type": "config_patch", "version": 1, "task": "sarcasm", **fields})


def test_parse_and_apply():
    patch = parse_patch(raw(system_prompt="You spot irony.", few_shot=[SHOT]), SARCASM)
    messages = patch.apply(SARCASM).prompt(EX)
    assert [m["role"] for m in messages] == ["system", "user", "assistant", "user"]
    assert messages[0]["content"] == "You spot irony."
    assert "toaster" in messages[1]["content"] and messages[2]["content"] == "yes"
    assert messages[3] == SARCASM.prompt(EX)[0]
    # Answers and gold labels are unchanged.
    assert patch.apply(SARCASM).choices == SARCASM.choices
    assert patch.apply(SARCASM).gold(EX) == 1


def test_regression_gets_the_system_prompt_only():
    patch = ConfigPatch(task="sarcasm", system_prompt="Be terse.", few_shot=(SHOT,))
    mmlu = {"id": "m", "subject": "x", "question": "q", "choices": ["a", "b", "c", "d"], "answer": 0}
    messages = patch.apply(MMLU, with_examples=False).prompt(mmlu)
    assert [m["role"] for m in messages] == ["system", "user"]


def test_round_trip():
    patch = ConfigPatch(task="sarcasm", system_prompt="x", few_shot=(SHOT,))
    assert parse_patch(patch.dumps(), SARCASM) == patch


@pytest.mark.parametrize(
    "text, message",
    [
        (raw(), "needs a system_prompt"),
        (raw(system_prompt="x", extra=1), "unknown fields"),
        (json.dumps({"type": "config_patch", "version": 1, "task": "mmlu", "system_prompt": "x"}), "bounty's task"),
        (raw(system_prompt=""), "non-empty"),
        (raw(system_prompt="x" * 4001), "longer than"),
        (raw(few_shot=[{"text": "no label"}]), "not a valid sarcasm example"),
        (raw(few_shot=[SHOT] * 17), "at most 16"),
        ("{", "not valid JSON"),
    ],
)
def test_rejects_bad_patches(text, message):
    with pytest.raises(PatchError, match=message):
        parse_patch(text, SARCASM)

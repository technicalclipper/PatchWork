import hashlib

import pytest
import torch

from patchwork_eval.data import commitment
from patchwork_eval.score import choice_token_ids, pick, to_bps
from patchwork_eval.tasks import MMLU, SARCASM, get_task


class FakeTokenizer:
    """Maps each distinct string to its own token id."""

    def __init__(self, shared: dict[str, int] | None = None):
        self.vocab: dict[str, int] = dict(shared or {})

    def encode(self, text, add_special_tokens=False):
        return [self.vocab.setdefault(text, len(self.vocab) + 100)]


def test_to_bps_floors_and_handles_empty():
    assert to_bps(0, 0) == 0
    assert to_bps(1, 3) == 3333
    assert to_bps(2, 3) == 6666
    assert to_bps(300, 300) == 10_000


def test_sarcasm_gold_and_prompt():
    assert SARCASM.gold({"label": "sarcastic"}) == 0
    assert SARCASM.gold({"label": "not_sarcastic"}) == 1
    with pytest.raises(ValueError):
        SARCASM.gold({"label": "maybe"})
    msg = SARCASM.prompt({"text": "Area man wins"})[0]["content"]
    assert "Area man wins" in msg and "yes or no" in msg


def test_mmlu_prompt_lists_options():
    ex = {"subject": "high_school_physics", "question": "Q?", "choices": ["a", "b", "c", "d"], "answer": 2}
    msg = MMLU.prompt(ex)[0]["content"]
    assert "high school physics" in msg
    assert "C. c" in msg
    assert MMLU.gold(ex) == 2


def test_get_task_unknown():
    with pytest.raises(ValueError):
        get_task("nope")


def test_choice_token_ids_pools_spellings():
    tok = FakeTokenizer()
    ids = choice_token_ids(tok, ("yes", "no"))
    assert len(ids) == 2
    assert len(ids[0]) > 1  # yes, Yes, YES, " yes", ...
    assert not set(ids[0]) & set(ids[1])


def test_choice_token_ids_rejects_shared_tokens():
    tok = FakeTokenizer()
    # Make "No" and "Yes" map to the same id.
    tok.vocab["Yes"] = 7
    tok.vocab["No"] = 7
    with pytest.raises(ValueError):
        choice_token_ids(tok, ("yes", "no"))


def test_pick_pools_and_breaks_ties_low():
    logprobs = torch.full((10,), -20.0)
    logprobs[1] = -1.0
    logprobs[2] = -1.0  # second spelling of choice 0
    logprobs[3] = -0.8  # choice 1 single spelling
    best, pooled = pick(logprobs, [[1, 2], [3]])
    assert best == 0  # log(2e^-1) = -0.31 > -0.8
    assert pooled[0] > pooled[1]

    tie = torch.zeros(4)
    assert pick(tie, [[0], [1]])[0] == 0


def test_commitment_matches_sha256_of_concat():
    salt = bytes(range(32))
    assert commitment(b"data", salt) == hashlib.sha256(b"data" + salt).hexdigest()
    with pytest.raises(ValueError):
        commitment(b"data", b"short")

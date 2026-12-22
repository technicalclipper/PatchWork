import random

import pytest
import torch

from patchwork_agent.methods import dpo, get_method, prompt_search
from patchwork_agent.strategy import StrategyError, parse_strategy
from patchwork_eval.tasks import MMLU, SARCASM


def test_registry():
    assert get_method("dpo").DELIVERABLE == "lora_adapter"
    assert get_method("prompt_search").DELIVERABLE == "config_patch"
    with pytest.raises(ValueError, match="unknown method"):
        get_method("rlhf")


def test_dpo_loss_prefers_the_chosen_answer():
    ref = torch.tensor([-1.0, -1.0])
    # Policy moved toward the chosen answer on pair 0 and away on pair 1.
    loss, margin = dpo.dpo_loss(torch.tensor([-0.5, -1.5]), torch.tensor([-1.5, -0.5]), ref, ref, beta=0.1)
    assert margin.tolist() == [1.0, -1.0]
    better, _ = dpo.dpo_loss(torch.tensor([-0.5, -0.5]), torch.tensor([-1.5, -1.5]), ref, ref, beta=0.1)
    assert better < loss
    # At the reference, the loss is log 2.
    same, _ = dpo.dpo_loss(ref, ref, ref, ref, beta=0.1)
    assert same == pytest.approx(0.6931, abs=1e-4)


def test_dpo_answer_logps_sum_only_answer_tokens():
    class Model:
        def __call__(self, input_ids, attention_mask, logits_to_keep):
            logits = torch.full((input_ids.shape[0], logits_to_keep, 10), -30.0)
            logits[..., 9] = 0.0  # always predicts token 9
            return type("Out", (), {"logits": logits})()

    from patchwork_agent.methods.lora_sft import collate

    batch = collate([([1, 2, 9, 9], 2), ([1, 9], 1)], 0, "cpu")
    logps, counts = dpo.answer_logps(Model(), batch)
    assert counts.tolist() == [2, 1]
    assert logps.tolist() == pytest.approx([0.0, 0.0], abs=1e-6)


def test_dpo_rejected_is_a_wrong_answer():
    rng = random.Random(0)
    assert dpo.rejected_choice(SARCASM, {"text": "x", "label": "sarcastic"}, rng) == 1
    ex = {"subject": "s", "question": "q", "choices": list("abcd"), "answer": 2}
    assert {dpo.rejected_choice(MMLU, ex, rng) for _ in range(50)} == {0, 1, 3}


def test_dpo_settings():
    s = dpo.settings({"beta": "0.2", "epochs": 3, "learning_rate": "5e-5"})
    assert (s["beta"], s["epochs"], s["learning_rate"], s["batch_size"]) == (0.2, 3, 5e-5, 8)
    with pytest.raises(ValueError):
        dpo.settings({"beta": 0})
    with pytest.raises(ValueError, match="unknown"):
        dpo.settings({"gamma": 1})
    assert dpo.estimate_seconds(0.5, 2000, {}) > 1.5 * get_method("lora_sft").estimate_seconds(0.5, 2000, {})


def test_prompt_search_picks_balanced_examples():
    pool = [{"text": str(i), "label": "sarcastic" if i < 30 else "not_sarcastic"} for i in range(100)]
    picked = prompt_search.pick_examples(pool, SARCASM, 8, random.Random(1))
    assert len(picked) == 8
    assert sum(SARCASM.gold(e) == 0 for e in picked) == 4
    assert prompt_search.pick_examples(pool[:3], SARCASM, 8, random.Random(1)).__len__() == 3


def test_prompt_search_settings_and_estimate():
    s = prompt_search.settings({"shots": [8, 4, 4]})
    assert s["shots"] == [4, 8]
    assert prompt_search.candidate_count(s, "sarcasm") == (4, 4)
    with pytest.raises(ValueError):
        prompt_search.settings({"shots": [0]})
    with pytest.raises(ValueError):
        prompt_search.settings({"system_prompts": [""]})
    assert prompt_search.vram_gb(0.5) < get_method("lora_sft").vram_gb(0.5)


def strategy(**fields):
    return {"strategy": "s", "matches": ["sarcasm"], **fields}


def test_strategy_deliverable_follows_the_method():
    s = parse_strategy(strategy(steps=[{"method": "prompt_search"}]))
    assert s.deliverable == "config_patch"
    assert s.matches_spec({"task": "sarcasm", "deliverable": "config_patch"})
    assert s.matches_spec({"task": "sarcasm", "deliverable": "any"})
    assert not s.matches_spec({"task": "sarcasm"})  # lora_adapter by default
    with pytest.raises(StrategyError, match="makes a config_patch"):
        parse_strategy(strategy(steps=[{"method": "prompt_search"}], deliverable="lora_adapter"))
    with pytest.raises(StrategyError, match="unknown parameters"):
        parse_strategy(strategy(steps=[{"method": "dpo", "gamma": 1}]))


def test_shipped_strategies_load():
    from pathlib import Path

    from patchwork_agent.strategy import load_strategies

    names = {s.name: s for s in load_strategies(Path(__file__).parents[2] / "strategies")}
    assert names["sarcasm-dpo"].steps[0].method == "dpo"
    assert names["prompt-fewshot"].deliverable == "config_patch"

import pytest

from patchwork_agent.hardware import Gpu, hf_model_id
from patchwork_agent.rules import Rules, decide
from patchwork_agent.strategy import StrategyError, load_strategy, parse_strategy

STRATEGY = parse_strategy(
    {
        "strategy": "s",
        "matches": ["sarcasm"],
        "steps": [{"method": "lora_sft", "epochs": 2, "holdout": 200}],
        "budget": {"max_gpu_hours": 1, "max_entry_fee_usdc": 1.0},
    }
)
SPEC = {"task": "sarcasm", "deliverable": "lora_adapter"}
GPU = Gpu("Test GPU", 6.0)
NOW = 1_000_000


def bounty(**over):
    b = {
        "id": 7,
        "status": "open",
        "reward": "100000000",  # 10 tokens
        "entryFee": "5000000",  # 0.5
        "minLevel": 0,
        "deadline": NOW + 3600,
        "targetScore": 8000,
        "maxRegression": 200,
    }
    b.update(over)
    return b


def run(b=None, spec=SPEC, strategy=STRATEGY, rules=None, gpu=GPU, params_b=0.5, rows=2000, **kw):
    return decide(b or bounty(), spec, strategy, rules or Rules(), gpu, params_b, rows, NOW, **kw)


def test_enters_a_matching_bounty_with_an_estimate():
    d = run()
    assert d.enter
    assert d.est_seconds and d.est_seconds < 600
    assert d.entry_fee == 0.5 and d.reward == 10
    assert "→ entering" in d.message("sarcasm", 0.5)


@pytest.mark.parametrize(
    "kwargs, reason",
    [
        ({"b": bounty(status="scoring")}, "bounty is scoring"),
        ({"spec": None}, "spec could not be loaded"),
        ({"spec": {"task": "math"}}, "no strategy"),
        ({"rules": Rules(tasks=["math"])}, "not in my rules"),
        ({"b": bounty(minLevel=2)}, "needs level 2"),
        ({"b": bounty(reward="5000000")}, "below my minimum"),
        ({"b": bounty(entryFee="20000000")}, "above my limit"),
        ({"fees_today": 9.8}, "daily limit"),
        ({"params_b": None}, "size"),
        ({"params_b": 7.0}, "larger than my limit"),
        ({"gpu": None}, "no CUDA GPU"),
        ({"params_b": 1.5}, "needs about"),
        ({"b": bounty(deadline=NOW + 60)}, "before the deadline"),
        ({"rules": Rules(min_reward=0, gpu_cost_per_hour=1000.0)}, "cost"),
    ],
)
def test_skips_with_a_reason(kwargs, reason):
    strategy = None if kwargs.get("spec", SPEC) == {"task": "math"} else STRATEGY
    d = run(strategy=strategy, **kwargs)
    assert not d.enter
    assert reason in d.reason
    assert d.message("sarcasm", 0.5).startswith("Skipping:")


def test_strategy_budget_caps_the_fee_below_the_rules():
    strategy = parse_strategy({**_raw(), "budget": {"max_entry_fee_usdc": 0.25}})
    assert not run(strategy=strategy).enter


def test_rules_load_and_reject_unknown_keys(tmp_path):
    f = tmp_path / "rules.yaml"
    f.write_text("tasks: [Sarcasm]\nmin_reward: 2\nauto_enter: false\n")
    rules = Rules.load(f)
    assert rules.tasks == ["sarcasm"] and rules.min_reward == 2.0 and rules.auto_enter is False
    with pytest.raises(ValueError, match="unknown rules"):
        Rules.from_dict({"max_fee": 1})


def _raw():
    return {"strategy": "s", "matches": ["sarcasm"], "steps": [{"method": "lora_sft"}]}


def test_strategy_validation():
    with pytest.raises(StrategyError, match="not supported yet"):
        parse_strategy({**_raw(), "steps": [{"method": "rome"}]})
    with pytest.raises(StrategyError, match="matches"):
        parse_strategy({**_raw(), "matches": []})
    with pytest.raises(StrategyError, match="deliverable"):
        parse_strategy({**_raw(), "deliverable": "weight_delta"})
    s = parse_strategy({**_raw(), "matches": ["*"]})
    assert s.matches_spec({"task": "anything"})
    assert not s.matches_spec({"task": "x", "deliverable": "config_patch"})


def test_repo_strategies_load():
    s = load_strategy("strategies/label-lora-sft.yaml")
    assert s.matches_spec({"task": "sarcasm"}) and s.steps[0].method == "lora_sft"


def test_hf_model_id():
    assert hf_model_id("hf://Qwen/Qwen2.5-0.5B-Instruct") == "Qwen/Qwen2.5-0.5B-Instruct"
    assert hf_model_id("Qwen/Qwen2.5-0.5B-Instruct") == "Qwen/Qwen2.5-0.5B-Instruct"

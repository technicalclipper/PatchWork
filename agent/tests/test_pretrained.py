import json
from pathlib import Path

import pytest

from patchwork_agent.events import Events
from patchwork_agent.hardware import Gpu
from patchwork_agent.methods import get_method, lora_sft, pretrained
from patchwork_agent.rules import Rules, decide
from patchwork_agent.strategy import load_strategies, parse_strategy
from patchwork_eval.tasks import SARCASM

ROOT = Path(__file__).parents[2]
MODEL = "Qwen/Qwen2.5-0.5B-Instruct"
ROWS = [{"text": f"headline {i}", "label": "yes" if i % 2 else "no"} for i in range(1000)]


def fake_adapter(tmp_path: Path, base: str = MODEL) -> Path:
    d = tmp_path / "adapter"
    d.mkdir()
    (d / "adapter_config.json").write_text(json.dumps({"base_model_name_or_path": base}))
    (d / "adapter_model.safetensors").write_bytes(b"\0" * 64)
    return d


def test_copies_the_adapter_and_holds_out_what_lora_sft_held_out(tmp_path):
    src = fake_adapter(tmp_path)
    out = pretrained.train(MODEL, SARCASM, ROWS, tmp_path / "fix", {"path": str(src)}, Events())
    assert sorted(p.name for p in out.fix_dir.iterdir()) == ["adapter_config.json", "adapter_model.safetensors"]
    assert out.heldout == lora_sft.split(ROWS, 200, 0)[1]
    assert out.steps == 0 and out.train_examples == 800


def test_refuses_an_adapter_for_another_model(tmp_path):
    src = fake_adapter(tmp_path, base="Qwen/Qwen2.5-1.5B-Instruct")
    with pytest.raises(ValueError, match="is for Qwen/Qwen2.5-1.5B-Instruct"):
        pretrained.train(MODEL, SARCASM, ROWS, tmp_path / "fix", {"path": str(src)}, Events())


def test_settings():
    with pytest.raises(ValueError, match="needs `path`"):
        pretrained.settings({})
    with pytest.raises(ValueError, match="unknown"):
        pretrained.settings({"path": "x", "epochs": 2})
    assert get_method("pretrained").DELIVERABLE == "lora_adapter"


def test_demo_strategy_points_at_the_shipped_adapter():
    (strategy,) = load_strategies(ROOT / "demo" / "strategies")
    step = strategy.steps[0]
    assert step.method == "pretrained"
    src = pretrained.adapter_dir(step.params["path"])
    config = json.loads((src / "adapter_config.json").read_text())
    assert config["base_model_name_or_path"] == MODEL
    assert (src / "adapter_model.safetensors").stat().st_size > 1_000_000


def test_needs_no_gpu_but_training_does():
    bounty = {
        "id": 1, "status": "open", "reward": "1000000000", "entryFee": "5000000", "minLevel": 0,
        "deadline": 10_000, "targetScore": 8000, "maxRegression": 200,
    }
    spec = {"task": "sarcasm", "deliverable": "lora_adapter"}

    def strategy(step):
        return parse_strategy({"strategy": "s", "matches": ["sarcasm"], "steps": [step]})

    cpu = decide(bounty, spec, strategy({"method": "pretrained", "path": "x"}), Rules(), None, 0.5, 2000, 0)
    assert cpu.enter, cpu.reason
    assert cpu.est_cost == 0 and "no GPU needed" in cpu.message("sarcasm", 0.5)
    sft = decide(bounty, spec, strategy({"method": "lora_sft"}), Rules(), None, 0.5, 2000, 0)
    assert not sft.enter and "no CUDA GPU" in sft.reason
    small = decide(bounty, spec, strategy({"method": "pretrained", "path": "x"}), Rules(), Gpu("Tiny", 0.1), 0.5, 2000, 0)
    assert small.enter, small.reason

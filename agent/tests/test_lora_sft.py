import pytest
import torch

from patchwork_agent.methods import lora_sft


def test_settings_fill_defaults_and_coerce_yaml_strings():
    s = lora_sft.settings({"learning_rate": "2e-4", "epochs": "3"})
    assert s["learning_rate"] == 2e-4 and s["epochs"] == 3 and s["rank"] == 16
    with pytest.raises(ValueError, match="unknown parameters"):
        lora_sft.settings({"lr": 1})


def test_split_is_seeded_and_holds_out_at_most_a_fifth():
    rows = [{"id": i} for i in range(100)]
    a = lora_sft.split(rows, 50, seed=0)
    b = lora_sft.split(rows, 50, seed=0)
    assert a == b
    train, heldout = a
    assert len(heldout) == 20 and len(train) == 80
    assert {r["id"] for r in train}.isdisjoint(r["id"] for r in heldout)


def test_collate_left_pads_and_labels_only_the_answer_tail():
    batch = [([1, 2, 3, 9, 8], 2), ([4, 5, 7, 8], 2)]
    out = lora_sft.collate(batch, pad_id=0, device="cpu")
    assert out["input_ids"].tolist() == [[1, 2, 3, 9, 8], [0, 4, 5, 7, 8]]
    assert out["attention_mask"].tolist() == [[1, 1, 1, 1, 1], [0, 1, 1, 1, 1]]
    assert out["labels"].tolist() == [[9, 8], [7, 8]]
    assert out["keep"] == 3


def test_answer_loss_scores_the_last_positions():
    class Model:
        """Logits that always predict token 9 at every kept position."""

        def __call__(self, input_ids, attention_mask, logits_to_keep):
            logits = torch.full((input_ids.size(0), logits_to_keep, 12), -20.0)
            logits[..., 9] = 20.0
            return type("Out", (), {"logits": logits})

    good = lora_sft.collate([([1, 2, 9, 9], 2)], 0, "cpu")
    bad = lora_sft.collate([([1, 2, 5, 5], 2)], 0, "cpu")
    assert lora_sft.answer_loss(Model(), good) < 1e-3
    assert lora_sft.answer_loss(Model(), bad) > 10


def test_encode_puts_the_answer_after_the_generation_prompt():
    from patchwork_eval.tasks import SARCASM

    class Tok:
        unk_token_id = 0
        eos_token_id = 99

        def apply_chat_template(self, messages, tokenize, add_generation_prompt):
            assert not tokenize and add_generation_prompt
            return "PROMPT"

        def convert_tokens_to_ids(self, token):
            return 50 if token == "<|im_end|>" else 0

        def __call__(self, text, add_special_tokens):
            ids = {"PROMPT": [1, 2, 3], "yes": [7], "no": [8]}[text]
            return type("Enc", (), {"input_ids": ids})

    ids, n = lora_sft.encode(Tok(), SARCASM, {"text": "x", "label": "not_sarcastic"})
    assert ids == [1, 2, 3, 8, 50] and n == 2


def test_estimate_grows_with_model_size_and_data():
    small = lora_sft.estimate_seconds(0.5, 2000, {})
    assert 60 < small < 300
    assert lora_sft.estimate_seconds(1.5, 2000, {}) > 2.5 * small
    assert lora_sft.estimate_seconds(0.5, 4000, {}) > small

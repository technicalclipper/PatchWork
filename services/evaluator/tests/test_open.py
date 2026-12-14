import json

import pytest

from patchwork_evaluator.scoring import open_submission
from patchwork_seal import FixError, generate_keypair, seal_adapter


def sealed_fix(tmp_path, evaluator_public):
    d = tmp_path / "adapter"
    d.mkdir()
    (d / "adapter_config.json").write_text(json.dumps({"peft_type": "LORA"}))
    (d / "adapter_model.safetensors").write_bytes(b"w")
    return seal_adapter(d, evaluator_public)


def test_open_submission_returns_verified_archive(tmp_path):
    sk, pk = generate_keypair()
    fix = sealed_fix(tmp_path, pk)
    archive = open_submission(fix.blob, fix.sealed_key, fix.fix_hash, sk)
    assert archive.startswith(b"PK")


def test_open_submission_rejects_other_evaluator(tmp_path):
    _, pk = generate_keypair()
    other_sk, _ = generate_keypair()
    fix = sealed_fix(tmp_path, pk)
    with pytest.raises(FixError):
        open_submission(fix.blob, fix.sealed_key, fix.fix_hash, other_sk)

import io
import json
import zipfile

import pytest

from patchwork_seal import (
    FixError,
    fix_hash,
    generate_keypair,
    open_fix,
    open_key,
    pack_adapter,
    seal_adapter,
    seal_key,
    unpack_adapter,
)


def make_adapter(path, weights=b"weights"):
    path.mkdir(parents=True, exist_ok=True)
    (path / "adapter_config.json").write_text(json.dumps({"peft_type": "LORA", "r": 8}))
    (path / "adapter_model.safetensors").write_bytes(weights)
    return path


def zip_of(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


def test_pack_is_deterministic(tmp_path):
    a = make_adapter(tmp_path / "a")
    (a / "ignored.txt").write_text("not packed")
    first = pack_adapter(a)
    second = pack_adapter(a)
    assert first == second
    assert sorted(zipfile.ZipFile(io.BytesIO(first)).namelist()) == [
        "adapter_config.json",
        "adapter_model.safetensors",
    ]


def test_pack_requires_weights_and_config(tmp_path):
    d = tmp_path / "empty"
    d.mkdir()
    with pytest.raises(FixError):
        pack_adapter(d)


def test_seal_and_open_roundtrip(tmp_path):
    eval_sk, eval_pk = generate_keypair()
    sealed = seal_adapter(make_adapter(tmp_path / "a"), eval_pk)

    archive, key = open_fix(sealed.blob, sealed.sealed_key, eval_sk, sealed.fix_hash)

    assert key == sealed.key
    assert fix_hash(archive) == sealed.fix_hash
    out = unpack_adapter(archive, tmp_path / "out")
    assert (out / "adapter_model.safetensors").read_bytes() == b"weights"


def test_owner_can_open_with_resealed_key(tmp_path):
    eval_sk, eval_pk = generate_keypair()
    owner_sk, owner_pk = generate_keypair()
    sealed = seal_adapter(make_adapter(tmp_path / "a"), eval_pk)

    # Evaluator re-seals the fix key to the owner at settlement.
    owner_key = seal_key(open_key(sealed.sealed_key, eval_sk), owner_pk)

    archive, _ = open_fix(sealed.blob, owner_key, owner_sk, sealed.fix_hash)
    assert fix_hash(archive) == sealed.fix_hash


def test_wrong_secret_cannot_open(tmp_path):
    _, eval_pk = generate_keypair()
    stranger_sk, _ = generate_keypair()
    sealed = seal_adapter(make_adapter(tmp_path / "a"), eval_pk)
    with pytest.raises(FixError):
        open_fix(sealed.blob, sealed.sealed_key, stranger_sk, sealed.fix_hash)


def test_hash_mismatch_is_rejected(tmp_path):
    eval_sk, eval_pk = generate_keypair()
    sealed = seal_adapter(make_adapter(tmp_path / "a"), eval_pk)
    with pytest.raises(FixError, match="hash mismatch"):
        open_fix(sealed.blob, sealed.sealed_key, eval_sk, "00" * 32)


def test_tampered_blob_is_rejected(tmp_path):
    eval_sk, eval_pk = generate_keypair()
    sealed = seal_adapter(make_adapter(tmp_path / "a"), eval_pk)
    tampered = sealed.blob[:-1] + bytes([sealed.blob[-1] ^ 1])
    with pytest.raises(FixError):
        open_fix(tampered, sealed.sealed_key, eval_sk, sealed.fix_hash)


@pytest.mark.parametrize(
    "files",
    [
        {"adapter_config.json": b'{"peft_type":"LORA"}', "adapter_model.bin": b"pickle"},
        {"adapter_config.json": b'{"peft_type":"LORA"}', "adapter_model.safetensors": b"w", "evil.py": b"x"},
        {"adapter_config.json": b'{"peft_type":"LORA"}', "../adapter_model.safetensors": b"w"},
        {"adapter_config.json": b'{"peft_type":"LORA"}', "sub/adapter_model.safetensors": b"w"},
        {"adapter_config.json": b"not json", "adapter_model.safetensors": b"w"},
        {"adapter_config.json": b'{"peft_type":"IA3"}', "adapter_model.safetensors": b"w"},
    ],
)
def test_unpack_rejects_unsafe_or_invalid(tmp_path, files):
    with pytest.raises(FixError):
        unpack_adapter(zip_of(files), tmp_path / "out")
    assert not (tmp_path / "out" / "adapter_model.safetensors").exists()


def test_unpack_rejects_garbage(tmp_path):
    with pytest.raises(FixError):
        unpack_adapter(b"not a zip", tmp_path / "out")


PATCH = {"type": "config_patch", "version": 1, "task": "sarcasm", "system_prompt": "Spot irony."}


def test_config_patch_round_trip(tmp_path):
    from patchwork_seal import CONFIG_PATCH, pack_fix, unpack_fix

    src = tmp_path / "patch"
    src.mkdir()
    (src / "patch.json").write_text(json.dumps(PATCH))
    (src / "notes.txt").write_text("ignored")
    archive = pack_fix(src)
    assert zipfile.ZipFile(io.BytesIO(archive)).namelist() == ["patch.json"]
    kind, out = unpack_fix(archive, tmp_path / "out")
    assert kind == CONFIG_PATCH
    assert json.loads((out / "patch.json").read_text()) == PATCH
    with pytest.raises(FixError, match="only LoRA"):
        unpack_adapter(archive, tmp_path / "out2")


@pytest.mark.parametrize(
    "files, message",
    [
        ({"patch.json": json.dumps(PATCH).encode(), "adapter_config.json": b"{}"}, "not both"),
        ({"README.md": b"hi"}, "either a LoRA adapter"),
        ({"patch.json": b"[1]"}, "not a config patch"),
        ({"patch.json": b"x" * (64 * 1024 + 1)}, "larger than"),
    ],
)
def test_unpack_rejects_mixed_or_bad_patches(tmp_path, files, message):
    from patchwork_seal import unpack_fix

    with pytest.raises(FixError, match=message):
        unpack_fix(zip_of(files), tmp_path / "out")

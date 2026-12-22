"""High-level helpers: seal a fix for submission, open a submitted fix."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .crypto import decrypt_fix, encrypt_fix, new_fix_key, open_key, seal_key
from .pack import FixError, fix_hash, pack_fix


@dataclass(frozen=True)
class SealedFix:
    #: sha256 of the plaintext archive (hex), submitted on-chain.
    fix_hash: str
    #: Encrypted archive, uploaded to storage.
    blob: bytes
    #: Fix key encrypted to the evaluator, submitted on-chain.
    sealed_key: bytes
    #: The fix key itself. The agent keeps it private.
    key: bytes


def seal_fix(fix_dir: str | Path, evaluator_public: bytes) -> SealedFix:
    """Packs a fix directory (an adapter or a config patch) and seals it."""
    archive = pack_fix(fix_dir)
    key = new_fix_key()
    return SealedFix(
        fix_hash=fix_hash(archive),
        blob=encrypt_fix(archive, key),
        sealed_key=seal_key(key, evaluator_public),
        key=key,
    )


def open_fix(blob: bytes, sealed_key: bytes, secret: bytes, expected_hash: str) -> tuple[bytes, bytes]:
    """Opens a submitted fix with the recipient's secret key.

    Returns (archive, fix_key). Raises FixError if the key can't be opened,
    the blob can't be decrypted, or the archive doesn't match the hash
    committed on-chain.
    """
    key = open_key(sealed_key, secret)
    archive = decrypt_fix(blob, key)
    actual = fix_hash(archive)
    if actual != expected_hash.lower():
        raise FixError(f"fix hash mismatch: on-chain {expected_hash}, archive {actual}")
    return archive, key


#: Earlier name, from when every fix was an adapter.
seal_adapter = seal_fix

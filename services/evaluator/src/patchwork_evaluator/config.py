"""Evaluator settings, read from the environment (and .env)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

from patchwork_seal import public_key

ROOT = Path(__file__).resolve().parents[4]


@dataclass(frozen=True)
class Settings:
    #: X25519 secret key agents seal fix keys to.
    x25519_secret: bytes
    #: Where `patchwork://` blobs live on disk.
    storage_dir: Path
    #: Scratch space for unpacked fixes.
    work_dir: Path
    device: str | None

    @property
    def x25519_public(self) -> bytes:
        return public_key(self.x25519_secret)


def load_settings() -> Settings:
    load_dotenv(ROOT / ".env")
    secret_hex = os.environ.get("EVALUATOR_X25519_SECRET", "").strip()
    if not secret_hex:
        raise SystemExit(
            "EVALUATOR_X25519_SECRET is not set. Run `patchwork-evaluator keygen` to create one."
        )
    secret = bytes.fromhex(secret_hex)
    if len(secret) != 32:
        raise SystemExit("EVALUATOR_X25519_SECRET must be 32 bytes of hex")

    def path(var: str, default: str) -> Path:
        p = Path(os.environ.get(var, default))
        return p if p.is_absolute() else ROOT / p

    return Settings(
        x25519_secret=secret,
        storage_dir=path("STORAGE_DIR", ".data/storage"),
        work_dir=path("EVALUATOR_WORK_DIR", ".data/evaluator"),
        device=os.environ.get("EVALUATOR_DEVICE") or None,
    )

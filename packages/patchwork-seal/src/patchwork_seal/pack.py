"""Deterministic fix archives, with strict checks when unpacking.

A fix is a LoRA adapter directory. Only safetensors weights and a JSON config
are accepted: no pickled `.bin` / `.pt` files and no code, so loading a fix
from an unknown agent can't run anything.
"""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path

#: Files a fix archive may contain. Weights and config are required.
REQUIRED_FILES = ("adapter_config.json", "adapter_model.safetensors")
ALLOWED_FILES = (*REQUIRED_FILES, "README.md")

#: Largest archive accepted (LoRA adapters for small models are a few MB).
MAX_ARCHIVE_BYTES = 200 * 1024 * 1024

_FIXED_TIME = (1980, 1, 1, 0, 0, 0)


class FixError(Exception):
    """A fix could not be opened, verified or unpacked."""


def fix_hash(archive: bytes) -> str:
    """sha256 of the plaintext archive, hex. This is `fix_hash` on-chain."""
    return hashlib.sha256(archive).hexdigest()


def pack_adapter(adapter_dir: str | Path) -> bytes:
    """Zips an adapter directory deterministically (sorted, fixed timestamps,
    no compression), so the same files always give the same hash."""
    adapter_dir = Path(adapter_dir)
    names = sorted(p.name for p in adapter_dir.iterdir() if p.is_file() and p.name in ALLOWED_FILES)
    missing = [f for f in REQUIRED_FILES if f not in names]
    if missing:
        raise FixError(f"adapter directory is missing {', '.join(missing)}")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for name in names:
            info = zipfile.ZipInfo(name, date_time=_FIXED_TIME)
            info.external_attr = 0o644 << 16
            zf.writestr(info, (adapter_dir / name).read_bytes())
    return buf.getvalue()


def unpack_adapter(archive: bytes, dest: str | Path) -> Path:
    """Checks and extracts a fix archive into `dest`. Returns `dest`."""
    if len(archive) > MAX_ARCHIVE_BYTES:
        raise FixError(f"fix archive is larger than {MAX_ARCHIVE_BYTES} bytes")
    try:
        zf = zipfile.ZipFile(io.BytesIO(archive))
    except zipfile.BadZipFile as e:
        raise FixError("fix archive is not a valid zip file") from e

    with zf:
        infos = zf.infolist()
        names = [i.filename for i in infos]
        if len(names) != len(set(names)):
            raise FixError("fix archive has duplicate entries")
        for info in infos:
            # Plain names only: no folders, no path tricks.
            if info.filename not in ALLOWED_FILES:
                raise FixError(f"file not allowed in a fix: {info.filename!r}")
            if info.file_size > MAX_ARCHIVE_BYTES:
                raise FixError(f"{info.filename} is too large")
        missing = [f for f in REQUIRED_FILES if f not in names]
        if missing:
            raise FixError(f"fix archive is missing {', '.join(missing)}")

        try:
            config = json.loads(zf.read("adapter_config.json"))
        except (ValueError, UnicodeDecodeError) as e:
            raise FixError("adapter_config.json is not valid JSON") from e
        if not isinstance(config, dict) or config.get("peft_type") != "LORA":
            raise FixError("only LoRA adapters are supported")

        dest = Path(dest)
        dest.mkdir(parents=True, exist_ok=True)
        for name in names:
            (dest / name).write_bytes(zf.read(name))
    return dest

"""Deterministic fix archives, with strict checks when unpacking.

A fix is one of two kinds:

- `lora_adapter`: a LoRA adapter directory. Only safetensors weights and a
  JSON config: no pickled `.bin` / `.pt` files and no code, so loading a fix
  from an unknown agent can't run anything.
- `config_patch`: a `patch.json` (system prompt and worked examples, see
  patchwork_eval.patch). No weights at all.

Either may carry a README.md. An archive holds exactly one kind.
"""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path

LORA_ADAPTER = "lora_adapter"
CONFIG_PATCH = "config_patch"

#: Files each kind of fix requires.
KIND_FILES: dict[str, tuple[str, ...]] = {
    LORA_ADAPTER: ("adapter_config.json", "adapter_model.safetensors"),
    CONFIG_PATCH: ("patch.json",),
}
#: Kept for callers of the adapter-only API.
REQUIRED_FILES = KIND_FILES[LORA_ADAPTER]
#: Files a fix archive may contain.
ALLOWED_FILES = (*KIND_FILES[LORA_ADAPTER], *KIND_FILES[CONFIG_PATCH], "README.md")

#: Largest archive accepted (LoRA adapters for small models are a few MB).
MAX_ARCHIVE_BYTES = 200 * 1024 * 1024
#: Largest patch.json accepted.
MAX_PATCH_BYTES = 64 * 1024

_FIXED_TIME = (1980, 1, 1, 0, 0, 0)


class FixError(Exception):
    """A fix could not be opened, verified or unpacked."""


def fix_hash(archive: bytes) -> str:
    """sha256 of the plaintext archive, hex. This is `fix_hash` on-chain."""
    return hashlib.sha256(archive).hexdigest()


def kind_of(names) -> str:
    """Which kind of fix a set of file names is. Raises FixError if neither or both."""
    names = set(names)
    has = [k for k, files in KIND_FILES.items() if any(f in names for f in files)]
    if len(has) != 1:
        raise FixError(
            "a fix is either a LoRA adapter (adapter_config.json, adapter_model.safetensors) "
            "or a config patch (patch.json)" + (", not both" if has else "")
        )
    kind = has[0]
    missing = [f for f in KIND_FILES[kind] if f not in names]
    if missing:
        raise FixError(f"fix is missing {', '.join(missing)}")
    return kind


def pack_fix(fix_dir: str | Path) -> bytes:
    """Zips a fix directory deterministically (sorted, fixed timestamps, no
    compression), so the same files always give the same hash."""
    fix_dir = Path(fix_dir)
    names = sorted(p.name for p in fix_dir.iterdir() if p.is_file() and p.name in ALLOWED_FILES)
    kind_of(names)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for name in names:
            info = zipfile.ZipInfo(name, date_time=_FIXED_TIME)
            info.external_attr = 0o644 << 16
            zf.writestr(info, (fix_dir / name).read_bytes())
    return buf.getvalue()


#: Earlier name, from when every fix was an adapter.
pack_adapter = pack_fix


def unpack_fix(archive: bytes, dest: str | Path) -> tuple[str, Path]:
    """Checks and extracts a fix archive into `dest`. Returns (kind, dest).

    Only the archive's shape is checked here; a config patch's contents are
    checked against the bounty's task by patchwork_eval.patch.parse_patch.
    """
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
        kind = kind_of(names)

        if kind == LORA_ADAPTER:
            try:
                config = json.loads(zf.read("adapter_config.json"))
            except (ValueError, UnicodeDecodeError) as e:
                raise FixError("adapter_config.json is not valid JSON") from e
            if not isinstance(config, dict) or config.get("peft_type") != "LORA":
                raise FixError("only LoRA adapters are supported")
        else:
            info = zf.getinfo("patch.json")
            if info.file_size > MAX_PATCH_BYTES:
                raise FixError(f"patch.json is larger than {MAX_PATCH_BYTES} bytes")
            try:
                patch = json.loads(zf.read("patch.json"))
            except (ValueError, UnicodeDecodeError) as e:
                raise FixError("patch.json is not valid JSON") from e
            if not isinstance(patch, dict) or patch.get("type") != CONFIG_PATCH:
                raise FixError("patch.json is not a config patch")

        dest = Path(dest)
        dest.mkdir(parents=True, exist_ok=True)
        for name in names:
            (dest / name).write_bytes(zf.read(name))
    return kind, dest


def unpack_adapter(archive: bytes, dest: str | Path) -> Path:
    """Like unpack_fix, for callers that only accept LoRA adapters."""
    kind, dest = unpack_fix(archive, dest)
    if kind != LORA_ADAPTER:
        raise FixError("only LoRA adapters are supported")
    return dest

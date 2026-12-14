"""Fetches sealed fix blobs by URI.

Supported:
  patchwork://<path>   a file under STORAGE_DIR (the API stores uploads here)
  file://<path>        a local file
  https://...          downloaded over HTTPS
"""

from __future__ import annotations

import urllib.request
from pathlib import Path, PurePosixPath

from patchwork_seal import MAX_ARCHIVE_BYTES, FixError

# Sealed blobs are the archive plus a 40-byte nonce and tag.
MAX_BLOB_BYTES = MAX_ARCHIVE_BYTES + 64


def resolve_local(uri: str, storage_dir: Path) -> Path:
    if uri.startswith("patchwork://"):
        rel = PurePosixPath(uri.removeprefix("patchwork://"))
        if rel.is_absolute() or ".." in rel.parts or not rel.parts:
            raise FixError(f"invalid storage path in {uri!r}")
        return storage_dir.joinpath(*rel.parts)
    if uri.startswith("file://"):
        return Path(uri.removeprefix("file://"))
    raise FixError(f"not a local URI: {uri!r}")


def fetch_blob(uri: str, storage_dir: Path) -> bytes:
    if uri.startswith("https://"):
        with urllib.request.urlopen(uri, timeout=60) as resp:  # noqa: S310 (https only)
            data = resp.read(MAX_BLOB_BYTES + 1)
    else:
        path = resolve_local(uri, storage_dir)
        if not path.is_file():
            raise FixError(f"blob not found: {uri}")
        if path.stat().st_size > MAX_BLOB_BYTES:
            raise FixError("blob is too large")
        data = path.read_bytes()
    if len(data) > MAX_BLOB_BYTES:
        raise FixError("blob is too large")
    return data

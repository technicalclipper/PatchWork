from pathlib import Path

import pytest

from patchwork_evaluator.storage import fetch_blob, resolve_local
from patchwork_seal import FixError


def test_patchwork_uri_maps_into_storage_dir(tmp_path):
    p = resolve_local("patchwork://fixes/abc.sealed", tmp_path)
    assert p == tmp_path / "fixes" / "abc.sealed"


@pytest.mark.parametrize("uri", ["patchwork://../secret", "patchwork:///etc/passwd", "patchwork://", "ftp://x"])
def test_rejects_bad_uris(tmp_path, uri):
    with pytest.raises(FixError):
        resolve_local(uri, tmp_path)


def test_fetch_reads_stored_blob(tmp_path):
    (tmp_path / "fixes").mkdir()
    (tmp_path / "fixes" / "a.sealed").write_bytes(b"blob")
    assert fetch_blob("patchwork://fixes/a.sealed", tmp_path) == b"blob"


def test_fetch_missing_blob(tmp_path):
    with pytest.raises(FixError, match="not found"):
        fetch_blob("patchwork://fixes/missing.sealed", tmp_path)


def test_file_uri(tmp_path):
    f = tmp_path / "x.sealed"
    f.write_bytes(b"data")
    assert fetch_blob("file://" + str(f), Path("/unused")) == b"data"

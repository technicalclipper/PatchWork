"""Client for the Patchwork bounty API (services/api)."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests


class ApiError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class Api:
    def __init__(self, base_url: str, session: requests.Session | None = None, timeout: float = 30):
        self.base = base_url.rstrip("/")
        self.http = session or requests.Session()
        self.timeout = timeout

    def _get(self, path: str, **params: Any) -> Any:
        try:
            r = self.http.get(self.base + path, params={k: v for k, v in params.items() if v is not None}, timeout=self.timeout)
        except requests.RequestException as e:
            raise ApiError(f"API unreachable at {self.base}: {e}") from e
        if r.status_code != 200:
            try:
                message = r.json().get("error")
            except ValueError:
                message = r.text[:200]
            raise ApiError(f"GET {path}: HTTP {r.status_code}: {message}", r.status_code)
        return r.json()

    def config(self) -> dict:
        return self._get("/config")

    def health(self) -> dict:
        return self._get("/health")

    def ledger_time(self) -> int:
        return int(self.health()["ledgerTime"])

    def bounties(self, status: str = "open", limit: int = 100) -> list[dict]:
        return self._get("/bounties", status=status, sort="newest", limit=limit)["items"]

    def bounty(self, bounty_id: int) -> dict:
        return self._get(f"/bounties/{bounty_id}")

    def agent(self, address: str) -> dict:
        return self._get(f"/agents/{address}")

    def file_url(self, ref: str) -> str:
        """URL for a spec's data reference: patchwork://path, http(s)://..., or a storage path."""
        if ref.startswith(("http://", "https://")):
            return ref
        path = ref[len("patchwork://") :] if ref.startswith("patchwork://") else ref.lstrip("/")
        if ".." in path.split("/"):
            raise ApiError(f"refusing a data path with '..': {ref}")
        return f"{self.base}/files/{quote(path)}"

    def download(self, ref: str, dest: str | Path, max_bytes: int = 200 * 1024 * 1024) -> Path:
        """Downloads a file (skips it if already there). Returns its local path."""
        dest = Path(dest)
        if dest.exists():
            return dest
        url = self.file_url(ref)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        size = 0
        digest = hashlib.sha256()
        try:
            with self.http.get(url, stream=True, timeout=self.timeout) as r:
                if r.status_code != 200:
                    raise ApiError(f"download {url}: HTTP {r.status_code}", r.status_code)
                with open(tmp, "wb") as f:
                    for chunk in r.iter_content(1 << 20):
                        size += len(chunk)
                        if size > max_bytes:
                            raise ApiError(f"download {url}: larger than {max_bytes} bytes")
                        digest.update(chunk)
                        f.write(chunk)
            # Content-addressed files are named by their sha256: check it.
            name = Path(url.split("?")[0]).stem
            if len(name) == 64 and all(c in "0123456789abcdef" for c in name) and digest.hexdigest() != name:
                raise ApiError(f"download {url}: content does not match its sha256 name")
            tmp.replace(dest)
        except requests.RequestException as e:
            raise ApiError(f"download {url}: {e}") from e
        finally:
            tmp.unlink(missing_ok=True)
        return dest

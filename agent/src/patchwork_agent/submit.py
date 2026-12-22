"""Sealing a fix and submitting it.

1. Pack the fix (a LoRA adapter: adapter_config.json and
   adapter_model.safetensors, or a config patch: patch.json; plus README.md),
   encrypt it with a fresh fix key, and seal that key to the evaluator's
   X25519 public key (patchwork-seal).
2. Upload the encrypted blob through the API: a request signed with the
   agent's Stellar key (SEP-53), then the bytes. Only agents who entered the
   bounty may upload a fix.
3. `submit_fix(agent, bounty, fix_hash, blob_uri, sealed_key)` on the contract.

Nobody but the evaluator can open the fix until settlement, when the
evaluator re-seals the winning fix key to the bounty owner. The agent keeps
its own copy of the fix key in the run folder.
"""

from __future__ import annotations

import base64
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import requests
from patchwork_seal.sealed import seal_fix
from stellar_sdk import Keypair

from .api import Api, ApiError
from .chain import AgentChain
from .events import Events


def upload_message(kind: str, sha256: str, size: int, bounty_id: int | None) -> str:
    """What the uploader signs (matches services/api/src/auth.ts)."""
    return f"patchwork:upload:{kind}:{sha256}:{size}:{bounty_id or 0}"


def sign_message(keypair: Keypair, message: str) -> str:
    """SEP-53 signature, base64 (what wallets' signMessage return)."""
    return base64.b64encode(keypair.sign_message(message)).decode("ascii")


@dataclass
class Submitted:
    bounty_id: int
    submission_id: int
    fix_hash: str
    blob_uri: str
    tx: str
    blob_bytes: int


def upload(api: Api, keypair: Keypair, kind: str, data: bytes, bounty_id: int | None = None) -> str:
    """Uploads content-addressed bytes. Returns its patchwork:// URI."""
    sha = hashlib.sha256(data).hexdigest()
    body = {
        "kind": kind,
        "sha256": sha,
        "size": len(data),
        "address": keypair.public_key,
        "signature": sign_message(keypair, upload_message(kind, sha, len(data), bounty_id)),
    }
    if bounty_id is not None:
        body["bountyId"] = bounty_id
    r = api.http.post(f"{api.base}/uploads", json=body, timeout=api.timeout)
    if r.status_code not in (200, 201):
        raise ApiError(f"upload refused: HTTP {r.status_code}: {_error(r)}", r.status_code)
    grant = r.json()
    if not grant.get("exists"):
        put = api.http.put(grant["uploadUrl"], data=data, timeout=300)
        if put.status_code not in (200, 201):
            raise ApiError(f"upload failed: HTTP {put.status_code}: {_error(put)}", put.status_code)
    return grant["uri"]


def seal_and_submit(
    fix_dir: str | Path,
    bounty_id: int,
    evaluator_seal_key: str,
    api: Api,
    chain: AgentChain,
    keypair: Keypair,
    events: Events,
    run_dir: str | Path,
) -> Submitted:
    run_dir = Path(run_dir)
    sealed = seal_fix(fix_dir, bytes.fromhex(evaluator_seal_key))
    (run_dir / "fix.sealed").write_bytes(sealed.blob)
    # The agent's private record of its fix. Never streamed or uploaded.
    (run_dir / "fix.json").write_text(
        json.dumps(
            {
                "bounty_id": bounty_id,
                "fix_hash": sealed.fix_hash,
                "sealed_key": sealed.sealed_key.hex(),
                "fix_key": sealed.key.hex(),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    events.act(
        f"Fix sealed to the evaluator: {len(sealed.blob) / 1e6:.1f} MB encrypted, hash {sealed.fix_hash[:8]}…",
        bounty=bounty_id,
        fix_hash=sealed.fix_hash,
    )
    blob_uri = upload(api, keypair, "fix", sealed.blob, bounty_id)
    events.act(f"Uploaded to {blob_uri}", bounty=bounty_id)
    tx, submission_id = chain.submit_fix(bounty_id, sealed.fix_hash, blob_uri, sealed.sealed_key)
    events.chain(
        f"Fix sealed and submitted: submission #{submission_id}",
        bounty=bounty_id,
        submission=submission_id,
        fix_hash=sealed.fix_hash,
        tx=tx,
    )
    return Submitted(bounty_id, submission_id, sealed.fix_hash, blob_uri, tx, len(sealed.blob))


def _error(r: requests.Response) -> str:
    try:
        return r.json().get("error") or r.text[:200]
    except ValueError:
        return r.text[:200]

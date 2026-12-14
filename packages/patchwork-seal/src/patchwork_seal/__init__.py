"""Packing, sealing and opening Patchwork fixes.

How a fix travels (see docs/PLAN.md, "Key handling"):

    agent:     adapter dir --pack--> archive        fix_hash = sha256(archive)
               archive --SecretBox(k)--> blob        (uploaded to storage)
               k --SealedBox(evaluator pk)--> sealed_key
               submit_fix(fix_hash, blob_uri, sealed_key)    (on-chain)

    evaluator: k = open(sealed_key); archive = decrypt(blob, k); check fix_hash
               ... score ...
               owner_key = SealedBox(owner pk).seal(k)       (stored on settle)

    owner:     k = open(owner_key); archive = decrypt(blob, k); check fix_hash

SecretBox is XSalsa20-Poly1305 and SealedBox is X25519 + XSalsa20-Poly1305
(libsodium), so the web app can do the owner side with tweetnacl/libsodium.js.
"""

from .crypto import (
    KEY_BYTES,
    decrypt_fix,
    encrypt_fix,
    generate_keypair,
    new_fix_key,
    open_key,
    public_key,
    seal_key,
)
from .pack import (
    ALLOWED_FILES,
    MAX_ARCHIVE_BYTES,
    FixError,
    fix_hash,
    pack_adapter,
    unpack_adapter,
)
from .sealed import SealedFix, open_fix, seal_adapter

__all__ = [
    "ALLOWED_FILES",
    "KEY_BYTES",
    "MAX_ARCHIVE_BYTES",
    "FixError",
    "SealedFix",
    "decrypt_fix",
    "encrypt_fix",
    "fix_hash",
    "generate_keypair",
    "new_fix_key",
    "open_fix",
    "open_key",
    "pack_adapter",
    "public_key",
    "seal_adapter",
    "seal_key",
    "unpack_adapter",
]

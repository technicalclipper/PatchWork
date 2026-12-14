"""Encryption primitives (libsodium via PyNaCl)."""

from __future__ import annotations

import nacl.utils
from nacl.exceptions import CryptoError
from nacl.public import PrivateKey, PublicKey, SealedBox
from nacl.secret import SecretBox

from .pack import FixError

KEY_BYTES = SecretBox.KEY_SIZE  # 32


def generate_keypair() -> tuple[bytes, bytes]:
    """New X25519 key pair as (secret, public), 32 bytes each."""
    sk = PrivateKey.generate()
    return bytes(sk), bytes(sk.public_key)


def public_key(secret: bytes) -> bytes:
    return bytes(PrivateKey(secret).public_key)


def new_fix_key() -> bytes:
    """Random symmetric key for one fix."""
    return nacl.utils.random(KEY_BYTES)


def encrypt_fix(archive: bytes, key: bytes) -> bytes:
    """nonce (24 bytes) || XSalsa20-Poly1305 ciphertext."""
    return bytes(SecretBox(key).encrypt(archive))


def decrypt_fix(blob: bytes, key: bytes) -> bytes:
    try:
        return SecretBox(key).decrypt(blob)
    except CryptoError as e:
        raise FixError("could not decrypt the fix: wrong key or corrupted blob") from e


def seal_key(key: bytes, recipient_public: bytes) -> bytes:
    """Encrypts a fix key so only the recipient can open it (80 bytes)."""
    if len(key) != KEY_BYTES:
        raise ValueError("fix key must be 32 bytes")
    return bytes(SealedBox(PublicKey(recipient_public)).encrypt(key))


def open_key(sealed: bytes, secret: bytes) -> bytes:
    try:
        key = SealedBox(PrivateKey(secret)).decrypt(sealed)
    except CryptoError as e:
        raise FixError("could not open the sealed key: not addressed to this key pair") from e
    if len(key) != KEY_BYTES:
        raise FixError("sealed key has the wrong length")
    return key

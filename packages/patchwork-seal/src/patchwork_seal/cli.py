"""Command line for agents and owners.

  patchwork-seal keygen --out owner.key
      New X25519 key pair. Writes the secret (hex) to the file, prints the public key.

  patchwork-seal seal --adapter DIR --to EVALUATOR_PUBKEY_HEX --out DIR
      Packs and seals a fix (adapter or config patch). Writes fix.sealed (upload this) and fix.json
      (fix_hash and sealed_key for submit_fix, plus the private fix key).

  patchwork-seal open --blob fix.sealed --sealed-key HEX --secret-file owner.key \
      --hash FIX_HASH --out DIR
      Opens a fix (owner after settlement, or evaluator) and unpacks it.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .crypto import generate_keypair, public_key
from .pack import FixError, unpack_fix
from .sealed import open_fix, seal_adapter


def _read_secret(path: Path) -> bytes:
    secret = bytes.fromhex(path.read_text(encoding="utf-8").strip())
    if len(secret) != 32:
        raise SystemExit(f"{path}: expected a 32-byte hex secret key")
    return secret


def cmd_keygen(args) -> int:
    if args.out.exists():
        raise SystemExit(f"{args.out} already exists; not overwriting a key")
    secret, public = generate_keypair()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(secret.hex() + "\n", encoding="utf-8")
    print(json.dumps({"public_key": public.hex(), "secret_file": str(args.out)}, indent=2))
    return 0


def cmd_pubkey(args) -> int:
    print(public_key(_read_secret(args.secret_file)).hex())
    return 0


def cmd_seal(args) -> int:
    sealed = seal_adapter(args.adapter, bytes.fromhex(args.to))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "fix.sealed").write_bytes(sealed.blob)
    info = {
        "fix_hash": sealed.fix_hash,
        "sealed_key": sealed.sealed_key.hex(),
        "blob_bytes": len(sealed.blob),
        "fix_key": sealed.key.hex(),
    }
    (args.out / "fix.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in info.items() if k != "fix_key"}, indent=2))
    return 0


def cmd_open(args) -> int:
    try:
        archive, _ = open_fix(
            args.blob.read_bytes(),
            bytes.fromhex(args.sealed_key),
            _read_secret(args.secret_file),
            args.hash,
        )
        kind, _ = unpack_fix(archive, args.out)
    except FixError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    print(f"fix verified ({kind}) and unpacked to {args.out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="patchwork-seal")
    sub = p.add_subparsers(dest="cmd", required=True)

    k = sub.add_parser("keygen", help="new X25519 key pair")
    k.add_argument("--out", type=Path, required=True)
    k.set_defaults(func=cmd_keygen)

    pk = sub.add_parser("pubkey", help="print the public key for a secret key file")
    pk.add_argument("--secret-file", type=Path, required=True)
    pk.set_defaults(func=cmd_pubkey)

    s = sub.add_parser("seal", help="pack and seal a fix (adapter or config patch) for submission")
    s.add_argument("--adapter", "--fix", dest="adapter", type=Path, required=True, help="fix directory")
    s.add_argument("--to", required=True, help="evaluator public key (hex)")
    s.add_argument("--out", type=Path, required=True)
    s.set_defaults(func=cmd_seal)

    o = sub.add_parser("open", help="open and unpack a sealed fix")
    o.add_argument("--blob", type=Path, required=True)
    o.add_argument("--sealed-key", required=True, help="hex: owner_key or sealed_key from chain")
    o.add_argument("--secret-file", type=Path, required=True)
    o.add_argument("--hash", required=True, help="fix_hash from chain")
    o.add_argument("--out", type=Path, required=True)
    o.set_defaults(func=cmd_open)

    args = p.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())

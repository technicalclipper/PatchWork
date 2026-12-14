"""Evaluator command line.

  patchwork-evaluator keygen
      Creates the evaluator's X25519 key pair and stores the secret in .env.

  patchwork-evaluator pubkey
      Prints the public key agents seal fix keys to.

  patchwork-evaluator score --spec demo/bounty/spec.json \
      --hidden demo/bounty/hidden/test.jsonl \
      --blob patchwork://fixes/<hash>.sealed --sealed-key HEX --fix-hash HEX
      Opens and scores one sealed fix and prints the report.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from patchwork_seal import FixError, generate_keypair

from .config import ROOT, load_settings
from .storage import fetch_blob

ENV_VAR = "EVALUATOR_X25519_SECRET"


def cmd_keygen(_args) -> int:
    env = ROOT / ".env"
    text = env.read_text(encoding="utf-8") if env.exists() else ""
    for line in text.splitlines():
        if line.startswith(f"{ENV_VAR}=") and line.split("=", 1)[1].strip():
            raise SystemExit(f"{ENV_VAR} is already set in .env; not overwriting it")

    secret, public = generate_keypair()
    lines = [ln for ln in text.splitlines() if not ln.startswith(f"{ENV_VAR}=")]
    lines.append(f"{ENV_VAR}={secret.hex()}")
    env.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Stored {ENV_VAR} in {env.name}. Evaluator public key:\n{public.hex()}")
    return 0


def cmd_pubkey(_args) -> int:
    print(load_settings().x25519_public.hex())
    return 0


def cmd_score(args) -> int:
    # Imported here so keygen and pubkey start fast (no PyTorch import).
    from .scoring import Bounty, Scorer, open_submission

    settings = load_settings()
    bounty = Bounty.from_files(args.spec, args.hidden, ROOT)
    if args.limit:
        bounty = Bounty(
            base_model=bounty.base_model,
            task=bounty.task,
            target_bps=bounty.target_bps,
            max_regression_bps=bounty.max_regression_bps,
            hidden_test=bounty.hidden_test[: args.limit],
            regression=bounty.regression[: args.limit],
        )
    try:
        blob = fetch_blob(args.blob, settings.storage_dir)
        archive = open_submission(
            blob, bytes.fromhex(args.sealed_key), args.fix_hash, settings.x25519_secret
        )
        scorer = Scorer(bounty.base_model, device=args.device or settings.device)
        report = scorer.score_fix(bounty, archive, args.fix_hash, settings.work_dir)
    except FixError as e:
        print(json.dumps({"fix_hash": args.fix_hash, "rejected": str(e)}, indent=2))
        return 2
    print(json.dumps(report.to_dict(), indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="patchwork-evaluator")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("keygen", help="create the evaluator key pair").set_defaults(func=cmd_keygen)
    sub.add_parser("pubkey", help="print the evaluator public key").set_defaults(func=cmd_pubkey)

    s = sub.add_parser("score", help="open and score one sealed fix")
    s.add_argument("--spec", type=Path, required=True)
    s.add_argument("--hidden", type=Path, required=True, help="hidden test set (JSONL)")
    s.add_argument("--blob", required=True, help="patchwork://, file:// or https:// URI")
    s.add_argument("--sealed-key", required=True, help="hex, from submit_fix")
    s.add_argument("--fix-hash", required=True, help="hex, from submit_fix")
    s.add_argument("--limit", type=int, help="score only the first N examples of each set")
    s.add_argument("--device")
    s.set_defaults(func=cmd_score)

    args = p.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())

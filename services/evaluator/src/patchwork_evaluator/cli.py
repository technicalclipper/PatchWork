"""Evaluator command line.

Keys
  patchwork-evaluator keygen          create the X25519 key pair (secret goes into .env)
  patchwork-evaluator pubkey          print the public key agents seal fix keys to

Bounties
  patchwork-evaluator register BOUNTY_ID --spec SPEC --hidden TEST --salt HEX [--test-uri URI]
                                      hold a bounty's hidden test set (checked against the chain)
  patchwork-evaluator status BOUNTY_ID
  patchwork-evaluator score BOUNTY_ID score every unscored submission and post the scores
  patchwork-evaluator settle BOUNTY_ID
  patchwork-evaluator reveal BOUNTY_ID
  patchwork-evaluator run             do all of the above for registered bounties, in a loop

Audit (anyone, no keys)
  patchwork-evaluator audit BOUNTY_ID [--owner-key FILE] [--no-rescore] [--json]
                                      re-check a finished bounty from the chain and published files

Offline
  patchwork-evaluator score-fix --spec ... --hidden ... --blob URI --sealed-key HEX --fix-hash HEX
                                      score one sealed fix without touching the chain
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import logging
import sys
from pathlib import Path

from patchwork_seal import FixError, generate_keypair

from .config import ROOT, load_settings
from .storage import fetch_blob

ENV_VAR = "EVALUATOR_X25519_SECRET"


# -- keys ----------------------------------------------------------------------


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


# -- chain-backed commands -----------------------------------------------------


def _contract():
    from .chain import BountyContract

    load_settings()  # loads .env
    return BountyContract.from_env()


def _registry():
    from .registry import Registry

    return Registry(load_settings().work_dir / "bounties")


def _evaluator(device: str | None = None, scoring: bool = True):
    from .service import Evaluator, gpu_scorer

    settings = load_settings()
    return Evaluator(
        contract=_contract(),
        registry=_registry(),
        x25519_secret=settings.x25519_secret,
        storage_dir=settings.storage_dir,
        work_dir=settings.work_dir,
        score_fix=gpu_scorer(ROOT, settings.work_dir, device or settings.device) if scoring else None,
        root=ROOT,
    )


def _rel(path: Path) -> str:
    """Path relative to the repo root, with forward slashes."""
    path = path.resolve()
    try:
        return path.relative_to(ROOT).as_posix()
    except ValueError:
        return path.as_posix()


def cmd_register(args) -> int:
    from .registry import CommitmentMismatch, Registration

    bounty = _contract().get_bounty(args.bounty_id)
    spec = json.loads(args.spec.read_text(encoding="utf-8"))
    if bounty.model_uri.removeprefix("hf://") != spec["model"]["base"]:
        raise SystemExit(f"spec model {spec['model']['base']} differs from on-chain model {bounty.model_uri}")
    reg = Registration(
        bounty_id=args.bounty_id,
        spec=_rel(args.spec),
        hidden_test=_rel(args.hidden),
        salt=args.salt.lower(),
        test_uri=args.test_uri,
    )
    try:
        _registry().add(reg, bounty.test_hash)
    except CommitmentMismatch as e:
        print(f"refused: {e}", file=sys.stderr)
        return 1
    print(f"bounty #{args.bounty_id} registered: hidden test matches the on-chain commitment {bounty.test_hash}")
    return 0


def cmd_status(args) -> int:
    contract = _contract()
    b = contract.get_bounty(args.bounty_id)
    now = contract.latest_ledger_time()
    status = {
        "bounty": b.id,
        "status": b.status,
        "reward": b.reward,
        "target_score": b.target_score,
        "max_regression": b.max_regression,
        "deadline_in_seconds": b.deadline - now,
        "submissions": b.submission_count,
        "scored": b.scored_count,
        "leader": b.leader,
        "leader_score": b.leader_score,
        "winner": b.winner,
        "registered": _registry().get(b.id) is not None,
        "fixes": [
            {"id": s.id, "agent": s.agent, "score": s.score, "regression": s.regression,
             "clean": s.clean, "eligible": s.eligible}
            for s in contract.submissions(b)
        ],
    }
    print(json.dumps(status, indent=2))
    return 0


def cmd_score(args) -> int:
    outcomes = _evaluator(args.device).score_pending(args.bounty_id)
    for out in outcomes or ["nothing to score"]:
        print(out)
    return 0


def cmd_settle(args) -> int:
    out = _evaluator(scoring=False).settle(args.bounty_id)
    print(out)
    return 0 if out.action in ("settled", "refunded", "already-finished") else 3


def cmd_reveal(args) -> int:
    print(_evaluator(scoring=False).reveal(args.bounty_id))
    return 0


def cmd_publish_report(args) -> int:
    for out in _evaluator(args.device).rescore_for_report(args.bounty_id):
        print(out)
    return 0


def cmd_run(args) -> int:
    _evaluator(args.device).run(interval=args.interval)
    return 0


# -- offline -------------------------------------------------------------------


def cmd_score_fix(args) -> int:
    # Imported here so the other commands start fast (no PyTorch import).
    from .scoring import BountyData, Scorer, open_submission

    settings = load_settings()
    bounty = BountyData.from_files(args.spec, args.hidden, ROOT)
    if args.limit:
        bounty = dataclasses.replace(
            bounty,
            hidden_test=bounty.hidden_test[: args.limit],
            regression=bounty.regression[: args.limit],
            public_examples=bounty.public_examples[: args.limit],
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


def cmd_audit(args) -> int:
    from dotenv import load_dotenv

    from .audit import audit
    from .chain import BountyContract
    from .config import ROOT

    load_dotenv(ROOT / ".env")
    env = lambda name, default=None: (os.environ.get(name) or default or "").strip().strip('"')  # noqa: E731
    rpc = args.rpc or env("STELLAR_RPC_URL", "https://soroban-testnet.stellar.org")
    passphrase = args.passphrase or env("STELLAR_NETWORK_PASSPHRASE", "Test SDF Network ; September 2015")
    contract_id = args.contract or env("BOUNTY_CONTRACT_ID")
    if not contract_id:
        print("error: pass --contract or set BOUNTY_CONTRACT_ID", file=sys.stderr)
        return 2
    api = args.api or env("API_URL", "http://localhost:8787")
    secret = bytes.fromhex(args.owner_key.read_text().strip()) if args.owner_key else None
    quiet = (lambda *_: None) if args.json else (lambda m: print(f"  … {m}", file=sys.stderr))
    report = audit(
        BountyContract.reader(rpc, passphrase, contract_id),
        args.bounty_id,
        api,
        owner_secret=secret,
        device=args.device,
        rescore=not args.no_rescore,
        log=quiet,
    )
    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(f"Bounty #{report.bounty_id} ({report.status})")
        for c in report.checks:
            mark = {True: "✓", False: "✗", None: "–"}[c.ok]
            print(f"  {mark} {c.name:<13} {c.detail}")
        print("All checks passed." if report.passed else "Some checks FAILED.")
    return 0 if report.passed else 1


def main(argv: list[str] | None = None) -> int:
    # Trust the OS certificate store (TLS-inspecting proxies and antivirus).
    import truststore

    truststore.inject_into_ssl()
    # Check marks and arrows on Windows consoles.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    p = argparse.ArgumentParser(prog="patchwork-evaluator", description="Patchwork evaluator")
    p.add_argument("-v", "--verbose", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("keygen", help="create the evaluator key pair").set_defaults(func=cmd_keygen)
    sub.add_parser("pubkey", help="print the evaluator public key").set_defaults(func=cmd_pubkey)

    r = sub.add_parser("register", help="hold a bounty's hidden test set")
    r.add_argument("bounty_id", type=int)
    r.add_argument("--spec", type=Path, required=True)
    r.add_argument("--hidden", type=Path, required=True)
    r.add_argument("--salt", required=True, help="32-byte hex salt the owner committed with")
    r.add_argument("--test-uri", help="where the test set is published at reveal")
    r.set_defaults(func=cmd_register)

    for name, func, help_ in (
        ("status", cmd_status, "show a bounty and its fixes"),
        ("score", cmd_score, "score unscored fixes and post the scores"),
        ("settle", cmd_settle, "settle a finished bounty"),
        ("reveal", cmd_reveal, "publish the test set location and salt"),
    ):
        c = sub.add_parser(name, help=help_)
        c.add_argument("bounty_id", type=int)
        c.add_argument("--device")
        c.set_defaults(func=func)

    pr = sub.add_parser("publish-report", help="publish public score reports for a bounty's scored fixes (re-scores older ones)")
    pr.add_argument("bounty_id", type=int)
    pr.add_argument("--device")
    pr.set_defaults(func=cmd_publish_report)

    run = sub.add_parser("run", help="watch registered bounties and act when due")
    run.add_argument("--interval", type=float, default=15.0)
    run.add_argument("--device")
    run.set_defaults(func=cmd_run)

    a = sub.add_parser("audit", help="re-check a finished bounty from public data (anyone can run it)")
    a.add_argument("bounty_id", type=int)
    a.add_argument("--owner-key", type=Path, help="the owner's key file, to open and re-score the winning fix")
    a.add_argument("--no-rescore", action="store_true", help="skip the GPU steps")
    a.add_argument("--api", help="Patchwork API for published files (default API_URL or localhost)")
    a.add_argument("--rpc")
    a.add_argument("--passphrase")
    a.add_argument("--contract")
    a.add_argument("--device")
    a.add_argument("--json", action="store_true")
    a.set_defaults(func=cmd_audit)

    s = sub.add_parser("score-fix", help="score one sealed fix offline")
    s.add_argument("--spec", type=Path, required=True)
    s.add_argument("--hidden", type=Path, required=True, help="hidden test set (JSONL)")
    s.add_argument("--blob", required=True, help="patchwork://, file:// or https:// URI")
    s.add_argument("--sealed-key", required=True, help="hex, from submit_fix")
    s.add_argument("--fix-hash", required=True, help="hex, from submit_fix")
    s.add_argument("--limit", type=int, help="score only the first N examples of each set")
    s.add_argument("--device")
    s.set_defaults(func=cmd_score_fix)

    args = p.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        datefmt="%H:%M:%S",
    )
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())

"""Talks to the Patchwork bounty contract on Soroban.

Reads are simulated (free, no signature). Writes are simulated, prepared
(footprint and fees filled in), signed by the evaluator and sent, then
polled until they land.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
from typing import Callable, TypeVar
from dataclasses import dataclass

from stellar_sdk import Account, FeeBumpTransactionEnvelope, Keypair, SorobanServer, TransactionBuilder, TransactionEnvelope, scval
from stellar_sdk import xdr as stellar_xdr
from stellar_sdk.address import Address
from stellar_sdk.exceptions import BadResponseError, ConnectionError, PrepareTransactionException
from stellar_sdk.soroban_rpc import GetTransactionStatus, SendTransactionStatus

# Contract error codes (contracts/bounty/src/error.rs).
CONTRACT_ERRORS = {
    1: "BountyNotFound",
    2: "InvalidReward",
    3: "InvalidEntryFee",
    4: "InvalidTargetScore",
    5: "InvalidMaxRegression",
    6: "InvalidDeadline",
    7: "InvalidUri",
    8: "BountyClosed",
    9: "AlreadyEntered",
    10: "NotEntered",
    11: "LevelTooLow",
    12: "TooManySubmissions",
    13: "SubmissionNotFound",
    14: "InvalidScore",
    15: "AlreadyScored",
    16: "DeadlineNotReached",
    17: "UnscoredSubmissions",
    18: "MissingOwnerKey",
    19: "BountyNotOpen",
    20: "RefundTooEarly",
    21: "BountyNotFinished",
    22: "NotAuthorized",
    23: "AlreadyRevealed",
    24: "BountyFull",
    25: "InvalidSubmission",
}


#: Seconds a signed transaction stays valid.
TX_TIMEOUT = 120


#: Largest fee a transaction's own fee field holds (32 bits, in stroops: about 429 XLM).
MAX_TX_FEE = 2**32 - 1


def sign_soroban(tx: TransactionEnvelope, signer: Keypair, passphrase: str) -> TransactionEnvelope | FeeBumpTransactionEnvelope:
    """Signs a prepared Soroban transaction for sending.

    When the fee does not fit the transaction's 32-bit fee field (rent on a
    busy network can pass 429 XLM), it goes in a fee bump, as the Stellar CLI
    does: the inner transaction declares fee 0, its Soroban data still carries
    the resource fee, and the fee bump (64-bit fee) pays both.
    """
    if tx.transaction.fee <= MAX_TX_FEE:
        tx.sign(signer)
        return tx
    resource_fee = tx.transaction.soroban_data.resource_fee.int64
    inclusion = max(tx.transaction.fee - resource_fee, 100)
    tx.transaction.fee = 0
    tx.sign(signer)
    bump = TransactionBuilder.build_fee_bump_transaction(signer.public_key, inclusion, tx, passphrase)
    bump.sign(signer)
    return bump

T = TypeVar("T")


def retry(fn: Callable[[], T], attempts: int = 4, delay: float = 2.0) -> T:
    """Retries network failures and RPC server errors (5xx), which the public
    testnet RPC returns now and then. Contract errors are final."""
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except (ConnectionError, BadResponseError):  # BadResponseError is always a 5xx
            if attempt == attempts:
                raise
            time.sleep(delay * attempt)
    raise AssertionError("unreachable")


class ContractError(Exception):
    """A contract call failed. `code` and `name` are set for contract errors."""

    def __init__(self, message: str, code: int | None = None):
        self.code = code
        self.name = CONTRACT_ERRORS.get(code) if code else None
        super().__init__(f"{self.name} (#{code}): {message}" if code else message)


def _contract_error(message: str) -> ContractError:
    # Simulation errors look like "... Error(Contract, #16) ...".
    m = re.search(r"Error\(Contract, #(\d+)\)", message)
    return ContractError(message.splitlines()[0][:300], int(m.group(1)) if m else None)


def resolve_secret(value: str) -> str:
    """A raw S... secret, or the name of a Stellar CLI identity."""
    value = value.strip()
    if value.startswith("S") and len(value) == 56:
        return value
    stellar = shutil.which("stellar") or r"C:\Program Files (x86)\Stellar CLI\stellar.exe"
    try:
        out = subprocess.run(
            [stellar, "keys", "secret", value], capture_output=True, text=True, check=True, timeout=30
        )
    except (OSError, subprocess.CalledProcessError) as e:
        raise SystemExit(f"could not read the secret for Stellar identity {value!r}: {e}") from e
    return out.stdout.strip()


@dataclass
class Submission:
    bounty_id: int
    id: int
    agent: str
    fix_hash: str
    blob_uri: str
    sealed_key: bytes
    submitted_at: int
    score: int | None
    regression: int | None
    clean: bool
    eligible: bool


@dataclass
class Bounty:
    id: int
    owner: str
    reward: int
    entry_fee: int
    target_score: int
    max_regression: int
    test_hash: str
    model_uri: str
    spec_uri: str
    min_level: int
    deadline: int
    owner_pubkey: bytes
    created_at: int
    #: Open, Scoring (open and past the deadline), Settled or Refunded.
    status: str
    entry_count: int
    submission_count: int
    scored_count: int
    leader: int | None
    leader_score: int
    winner: int | None
    owner_key: bytes | None


def _native(value):
    """Addresses to strings, recursively."""
    if isinstance(value, Address):
        return value.address
    if isinstance(value, list):
        return [_native(v) for v in value]
    if isinstance(value, dict):
        return {k: _native(v) for k, v in value.items()}
    return value


def _bounty(d: dict) -> Bounty:
    return Bounty(
        id=d["id"],
        owner=d["owner"],
        reward=d["reward"],
        entry_fee=d["entry_fee"],
        target_score=d["target_score"],
        max_regression=d["max_regression"],
        test_hash=d["test_hash"].hex(),
        model_uri=d["model_uri"],
        spec_uri=d["spec_uri"],
        min_level=d["min_level"],
        deadline=d["deadline"],
        owner_pubkey=d["owner_pubkey"],
        created_at=d["created_at"],
        status=d["status"][0],
        entry_count=d["entry_count"],
        submission_count=d["submission_count"],
        scored_count=d["scored_count"],
        leader=d["leader"],
        leader_score=d["leader_score"],
        winner=d["winner"],
        owner_key=d["owner_key"],
    )


def _submission(d: dict) -> Submission:
    return Submission(
        bounty_id=d["bounty_id"],
        id=d["id"],
        agent=d["agent"],
        fix_hash=d["fix_hash"].hex(),
        blob_uri=d["blob_uri"],
        sealed_key=d["sealed_key"],
        submitted_at=d["submitted_at"],
        score=d["score"],
        regression=d["regression"],
        clean=d["clean"],
        eligible=d["eligible"],
    )


class BountyContract:
    def __init__(self, rpc_url: str, passphrase: str, contract_id: str, signer: Keypair):
        self.server = SorobanServer(rpc_url)
        self.passphrase = passphrase
        self.contract_id = contract_id
        self.signer = signer

    @classmethod
    def from_env(cls) -> "BountyContract":
        def need(var: str) -> str:
            v = os.environ.get(var, "").strip().strip('"')
            if not v:
                raise SystemExit(f"{var} is not set (see .env.example)")
            return v

        return cls(
            rpc_url=need("STELLAR_RPC_URL"),
            passphrase=need("STELLAR_NETWORK_PASSPHRASE"),
            contract_id=need("BOUNTY_CONTRACT_ID"),
            signer=Keypair.from_secret(resolve_secret(need("EVALUATOR_SECRET"))),
        )

    @classmethod
    def reader(cls, rpc_url: str, passphrase: str, contract_id: str) -> "BountyContract":
        """Read-only access: no key or funded account needed (reads are simulations)."""
        return cls(rpc_url, passphrase, contract_id, Keypair.random())

    @property
    def address(self) -> str:
        return self.signer.public_key

    # -- plumbing ----------------------------------------------------------

    def _build(self, function: str, args: list[stellar_xdr.SCVal], expires: int = 0):
        """`expires` is a ledger timestamp; 0 means no expiry (fine for reads)."""
        # Reads are only simulated, which needs no real account or sequence number.
        source = Account(self.signer.public_key, 0) if expires == 0 else self.server.load_account(self.signer.public_key)
        return (
            TransactionBuilder(source, self.passphrase, base_fee=100)
            .append_invoke_contract_function_op(self.contract_id, function, args)
            .add_time_bounds(0, expires)
            .build()
        )

    def _read(self, function: str, *args: stellar_xdr.SCVal):
        sim = retry(lambda: self.server.simulate_transaction(self._build(function, list(args))))
        if sim.error:
            raise _contract_error(sim.error)
        return _native(scval.to_native(sim.results[0].xdr))

    def _write(self, function: str, *args: stellar_xdr.SCVal) -> str:
        """Sends a transaction and waits for it. Returns the transaction hash."""
        # Expiry from ledger time, not the local clock, which may drift.
        expires = self.latest_ledger_time() + TX_TIMEOUT
        try:
            tx = retry(lambda: self.server.prepare_transaction(self._build(function, list(args), expires)))
        except PrepareTransactionException as e:
            raise _contract_error(str(e.simulate_transaction_response.error or e)) from e
        sent = self.server.send_transaction(sign_soroban(tx, self.signer, self.passphrase))
        if sent.status == SendTransactionStatus.ERROR:
            code = stellar_xdr.TransactionResult.from_xdr(sent.error_result_xdr).result.code
            raise ContractError(f"{function} rejected by the network: {code.name}")
        result = self.server.poll_transaction(sent.hash, max_attempts=60)
        if result.status != GetTransactionStatus.SUCCESS:
            raise ContractError(f"{function} transaction {sent.hash} ended with status {result.status}")
        return sent.hash

    # -- reads -------------------------------------------------------------

    def bounty_count(self) -> int:
        return self._read("bounty_count")

    def get_bounty(self, bounty_id: int) -> Bounty:
        return _bounty(self._read("get_bounty", scval.to_uint64(bounty_id)))

    def get_submission(self, bounty_id: int, submission_id: int) -> Submission:
        return _submission(
            self._read("get_submission", scval.to_uint64(bounty_id), scval.to_uint32(submission_id))
        )

    def submissions(self, bounty: Bounty) -> list[Submission]:
        return [self.get_submission(bounty.id, i) for i in range(1, bounty.submission_count + 1)]

    def get_config(self) -> dict:
        return self._read("get_config")

    def get_reveal(self, bounty_id: int) -> dict | None:
        return self._read("get_reveal", scval.to_uint64(bounty_id))

    def latest_ledger_time(self) -> int:
        """Close time of the latest ledger, which the contract compares deadlines against."""
        seq = retry(self.server.get_latest_ledger).sequence
        ledger = retry(lambda: self.server.get_ledgers(start_ledger=seq, limit=1)).ledgers[0]
        return int(ledger.ledger_close_time)

    # -- evaluator writes --------------------------------------------------

    def post_score(self, bounty_id: int, submission_id: int, score: int, regression: int) -> str:
        return self._write(
            "post_score",
            scval.to_uint64(bounty_id),
            scval.to_uint32(submission_id),
            scval.to_uint32(score),
            scval.to_int32(regression),
        )

    def settle(self, bounty_id: int, owner_key: bytes | None) -> str:
        key = scval.to_bytes(owner_key) if owner_key else scval.to_void()
        return self._write("settle", scval.to_uint64(bounty_id), key)

    def reveal(self, bounty_id: int, test_uri: str, salt: bytes) -> str:
        return self._write(
            "reveal",
            scval.to_address(self.address),
            scval.to_uint64(bounty_id),
            scval.to_string(test_uri),
            scval.to_bytes(salt),
        )

    def register_entry(self, bounty_id: int, agent: str) -> str:
        return self._write("register_entry", scval.to_uint64(bounty_id), scval.to_address(agent))

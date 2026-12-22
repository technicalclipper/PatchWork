"""The agent's own calls to the bounty contract.

Paid bounties are entered over x402 through the API (see x402.py). Free
bounties are entered here with `enter`, signed by the agent. Reads are
simulated; writes are simulated, prepared, signed, sent and polled. Their
expiry comes from ledger time, not the local clock.
"""

from __future__ import annotations

import re
import shutil
import subprocess
import time
from typing import Callable, TypeVar

from stellar_sdk import FeeBumpTransactionEnvelope, Keypair, SorobanServer, TransactionBuilder, TransactionEnvelope, scval
from stellar_sdk import xdr as stellar_xdr
from stellar_sdk.exceptions import BadResponseError, ConnectionError, PrepareTransactionException
from stellar_sdk.soroban_rpc import GetTransactionStatus, SendTransactionStatus

#: Contract error names (contracts/bounty/src/error.rs) the agent reports.
CONTRACT_ERRORS = {
    1: "BountyNotFound",
    8: "BountyClosed",
    25: "InvalidSubmission",
    9: "AlreadyEntered",
    10: "NotEntered",
    11: "LevelTooLow",
    12: "TooManySubmissions",
    19: "BountyNotOpen",
    24: "BountyFull",
}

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
    """Retries network failures and RPC server errors (5xx); contract errors are final."""
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except (ConnectionError, BadResponseError):  # BadResponseError is always a 5xx
            if attempt == attempts:
                raise
            time.sleep(delay * attempt)
    raise AssertionError("unreachable")


class ContractError(Exception):
    def __init__(self, message: str, code: int | None = None):
        self.code = code
        self.name = CONTRACT_ERRORS.get(code, f"Error{code}") if code else None
        super().__init__(f"{self.name} (#{code}): {message}" if code else message)


def contract_error(message: str) -> ContractError:
    m = re.search(r"Error\(Contract, #(\d+)\)", message)
    return ContractError(message.splitlines()[0][:300], int(m.group(1)) if m else None)


def resolve_keypair(value: str) -> Keypair:
    """A raw S... secret, or the name of a Stellar CLI identity."""
    value = value.strip().strip('"')
    if value.startswith("S") and len(value) == 56:
        return Keypair.from_secret(value)
    stellar = shutil.which("stellar") or r"C:\Program Files (x86)\Stellar CLI\stellar.exe"
    try:
        out = subprocess.run([stellar, "keys", "secret", value], capture_output=True, text=True, check=True, timeout=30)
    except (OSError, subprocess.CalledProcessError) as e:
        raise SystemExit(f"could not read the secret for Stellar identity {value!r}: {e}") from e
    return Keypair.from_secret(out.stdout.strip())


def return_value(meta_xdr: str | None):
    """A contract call's return value, from the transaction meta (v3 or v4)."""
    if not meta_xdr:
        return None
    meta = stellar_xdr.TransactionMeta.from_xdr(meta_xdr)
    for version in (meta.v4, meta.v3):
        soroban = getattr(version, "soroban_meta", None) if version else None
        if soroban is not None and soroban.return_value is not None:
            return scval.to_native(soroban.return_value)
    return None


class AgentChain:
    def __init__(self, rpc_url: str, passphrase: str, contract_id: str, signer: Keypair):
        self.server = SorobanServer(rpc_url)
        self.passphrase = passphrase
        self.contract_id = contract_id
        self.signer = signer

    @property
    def address(self) -> str:
        return self.signer.public_key

    def _build(self, function: str, args: list[stellar_xdr.SCVal], expires: int = 0):
        source = self.server.load_account(self.signer.public_key)
        return (
            TransactionBuilder(source, self.passphrase, base_fee=100)
            .append_invoke_contract_function_op(self.contract_id, function, args)
            .add_time_bounds(0, expires)
            .build()
        )

    def read(self, function: str, *args: stellar_xdr.SCVal):
        sim = retry(lambda: self.server.simulate_transaction(self._build(function, list(args))))
        if sim.error:
            raise contract_error(sim.error)
        return scval.to_native(sim.results[0].xdr)

    def write(self, function: str, *args: stellar_xdr.SCVal) -> str:
        """Sends a transaction and waits for it. Returns the transaction hash."""
        return self.call(function, *args)[0]

    def call(self, function: str, *args: stellar_xdr.SCVal) -> tuple[str, object]:
        """Sends a transaction and waits for it. Returns (hash, the function's return value)."""
        expires = retry(self.latest_ledger_time) + TX_TIMEOUT
        try:
            tx = retry(lambda: self.server.prepare_transaction(self._build(function, list(args), expires)))
        except PrepareTransactionException as e:
            raise contract_error(str(e.simulate_transaction_response.error or e)) from e
        sent = self.server.send_transaction(sign_soroban(tx, self.signer, self.passphrase))
        if sent.status == SendTransactionStatus.ERROR:
            code = stellar_xdr.TransactionResult.from_xdr(sent.error_result_xdr).result.code
            raise ContractError(f"{function} rejected by the network: {code.name}")
        result = self.server.poll_transaction(sent.hash, max_attempts=60)
        if result.status != GetTransactionStatus.SUCCESS:
            raise ContractError(f"{function} transaction {sent.hash} ended with status {result.status}")
        return sent.hash, return_value(result.result_meta_xdr)

    def latest_ledger_time(self) -> int:
        seq = self.server.get_latest_ledger().sequence
        return int(self.server.get_ledgers(start_ledger=seq, limit=1).ledgers[0].ledger_close_time)

    def get_entry(self, bounty_id: int, agent: str | None = None) -> int | None:
        """The agent's entry index on a bounty, or None if it has not entered."""
        return self.read("get_entry", scval.to_uint64(bounty_id), scval.to_address(agent or self.address))

    def agent_level(self, agent: str | None = None) -> int:
        return int(self.read("agent_level", scval.to_address(agent or self.address)))

    def submit_fix(self, bounty_id: int, fix_hash: str, blob_uri: str, sealed_key: bytes) -> tuple[str, int]:
        """Submits a sealed fix. Returns (transaction hash, submission id)."""
        tx, submission = self.call(
            "submit_fix",
            scval.to_address(self.address),
            scval.to_uint64(bounty_id),
            scval.to_bytes(bytes.fromhex(fix_hash)),
            scval.to_string(blob_uri),
            scval.to_bytes(sealed_key),
        )
        return tx, int(submission)

    def enter(self, bounty_id: int) -> str:
        """Enters a bounty with no entry fee. Returns the transaction hash."""
        return self.write("enter", scval.to_address(self.address), scval.to_uint64(bounty_id))

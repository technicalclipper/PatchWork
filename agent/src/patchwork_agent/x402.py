"""Paying a bounty's entry fee over x402 (HTTP 402, "exact" scheme on Stellar).

1. POST /bounties/:id/enter answers 402 with a PAYMENT-REQUIRED header: the
   token, amount and recipient (the treasury) it accepts.
2. The agent builds a token `transfer(agent, treasury, amount)` call, has the
   network simulate it, and signs only the authorization for its own address,
   valid for a couple of minutes. It never builds or pays for the transaction
   itself: the server (the facilitator) submits it and pays the network fee.
3. It repeats the request with the signed payment in PAYMENT-SIGNATURE. The
   server verifies it, checks the entry would succeed, settles the transfer and
   registers the entry on the contract.

This is the same payload the official @x402/stellar client produces; it is
written in Python so the agent needs no Node runtime.
"""

from __future__ import annotations

import base64
import json
import math
import time
from dataclasses import dataclass
from typing import Any

import requests
from stellar_sdk import Account, Keypair, SorobanServer, TransactionBuilder, scval
from stellar_sdk import xdr as stellar_xdr
from stellar_sdk.address import Address
from stellar_sdk.auth import authorize_entry

from .chain import retry

X402_VERSION = 2
#: Source account for the unsigned transaction. The facilitator rebuilds the
#: transaction with its own account, so this one is never used to pay.
NULL_ACCOUNT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
#: Seconds per ledger assumed when turning the payment timeout into an expiry
#: ledger. Higher than the real ~5s so the expiry never lands past what the
#: facilitator accepts.
LEDGER_SECONDS = 6

NETWORKS = {
    "Test SDF Network ; September 2015": "stellar:testnet",
    "Public Global Stellar Network ; September 2015": "stellar:pubnet",
}


class PaymentError(Exception):
    """The entry was refused or the payment could not be made."""

    def __init__(self, message: str, status: int | None = None, body: Any = None):
        super().__init__(message)
        self.status = status
        self.body = body


@dataclass
class Entry:
    bounty_id: int
    agent: str
    payment_tx: str
    entry_tx: str
    amount: int
    response: dict


def b64json_decode(value: str) -> dict:
    data = json.loads(base64.b64decode(value).decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("expected a JSON object")
    return data


def b64json_encode(value: dict) -> str:
    return base64.b64encode(json.dumps(value, separators=(",", ":")).encode("utf-8")).decode("ascii")


def choose_requirement(payment_required: dict, network: str, asset: str | None, max_amount: int) -> dict:
    """The "exact" Stellar option on our network (and token), if its amount is acceptable."""
    options = [
        a
        for a in payment_required.get("accepts", [])
        if a.get("scheme") == "exact" and a.get("network") == network and (asset is None or a.get("asset") == asset)
    ]
    if not options:
        raise PaymentError(f"the server accepts no exact payment on {network} in the expected token")
    option = options[0]
    amount = int(option["amount"])
    if amount <= 0:
        raise PaymentError(f"invalid amount {option['amount']!r}")
    if amount > max_amount:
        raise PaymentError(f"entry fee {amount} is above this agent's limit of {max_amount} token units")
    if not option.get("extra", {}).get("areFeesSponsored"):
        raise PaymentError("the server does not sponsor the network fee; the exact scheme requires it")
    return option


def build_payment(
    requirement: dict,
    keypair: Keypair,
    server: SorobanServer,
    network_passphrase: str,
) -> str:
    """Base64 XDR of the transfer transaction with the payer's authorization signed."""
    payer = keypair.public_key
    tx = (
        TransactionBuilder(Account(NULL_ACCOUNT, 0), network_passphrase, base_fee=100)
        .append_invoke_contract_function_op(
            contract_id=requirement["asset"],
            function_name="transfer",
            parameters=[
                scval.to_address(payer),
                scval.to_address(requirement["payTo"]),
                scval.to_int128(int(requirement["amount"])),
            ],
        )
        .set_timeout(0)
        .build()
    )
    sim = retry(lambda: server.simulate_transaction(tx))
    if sim.error or not sim.results:
        raise PaymentError(f"the transfer would fail: {describe_simulation_error(sim.error)}")

    entries = [stellar_xdr.SorobanAuthorizationEntry.from_xdr(a) for a in (sim.results[0].auth or [])]
    signers = [_auth_address(e) for e in entries]
    if signers != [payer]:
        raise PaymentError(f"expected to authorize as {payer} only, the transfer needs {signers}")

    timeout = int(requirement.get("maxTimeoutSeconds") or 60)
    expiry = retry(server.get_latest_ledger).sequence + max(1, math.floor(timeout / LEDGER_SECONDS))
    op = tx.transaction.operations[0]
    op.auth = [authorize_entry(e, keypair, expiry, network_passphrase) for e in entries]
    prepared = retry(lambda: server.prepare_transaction(tx))
    return prepared.to_xdr()


def _auth_address(entry: stellar_xdr.SorobanAuthorizationEntry) -> str | None:
    """The address an authorization entry is for (address credentials, v1 or v2).

    Other kinds (source account, delegates) are not accepted by the facilitator.
    """
    creds = entry.credentials
    kinds = stellar_xdr.SorobanCredentialsType
    if creds.type == kinds.SOROBAN_CREDENTIALS_ADDRESS:
        inner = creds.address
    elif creds.type == kinds.SOROBAN_CREDENTIALS_ADDRESS_V2:
        inner = creds.address_v2
    else:
        return None
    return Address.from_xdr_sc_address(inner.address).address


def describe_simulation_error(error: str | None) -> str:
    text = error or "no result"
    if "trustline entry is missing" in text:
        return "the agent has no trustline for the entry fee token"
    if "resulting balance is not within the allowed range" in text:
        return "the agent's balance is too low for the entry fee"
    return text.splitlines()[0][:300]


def enter_bounty(
    api_url: str,
    bounty_id: int,
    keypair: Keypair,
    server: SorobanServer,
    network_passphrase: str,
    max_amount: int,
    asset: str | None = None,
    session: requests.Session | None = None,
) -> Entry:
    """Pays the entry fee over x402 and returns the entry. Raises PaymentError on refusal."""
    http = session or requests.Session()
    url = f"{api_url.rstrip('/')}/bounties/{bounty_id}/enter"
    network = NETWORKS.get(network_passphrase)
    if network is None:
        raise PaymentError(f"no x402 network name for {network_passphrase!r}")

    # The first request carries no payment, so server errors are safe to retry.
    # The paid request below is never retried.
    for attempt in range(1, 4):
        first = http.post(url, timeout=60)
        if first.status_code < 500 or attempt == 3:
            break
        time.sleep(2 * attempt)
    if first.status_code != 402:
        raise PaymentError(_error_text(first), first.status_code, _json(first))
    header = first.headers.get("PAYMENT-REQUIRED")
    payment_required = b64json_decode(header) if header else _json(first)
    requirement = choose_requirement(payment_required, network, asset, max_amount)

    payload = {
        "x402Version": X402_VERSION,
        "resource": payment_required.get("resource"),
        "accepted": requirement,
        "payload": {"transaction": build_payment(requirement, keypair, server, network_passphrase)},
    }
    paid = http.post(url, headers={"PAYMENT-SIGNATURE": b64json_encode(payload)}, timeout=180)
    body = _json(paid)
    if paid.status_code != 200:
        raise PaymentError(_error_text(paid), paid.status_code, body)
    return Entry(
        bounty_id=bounty_id,
        agent=body["agent"],
        payment_tx=body["paymentTx"],
        entry_tx=body["entryTx"],
        amount=int(requirement["amount"]),
        response=body,
    )


def _json(response: requests.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _error_text(response: requests.Response) -> str:
    body = _json(response)
    message = body.get("error") if isinstance(body, dict) else None
    return f"HTTP {response.status_code}: {message or response.text[:300]}"

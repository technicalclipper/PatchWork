import pytest

from patchwork_agent.x402 import PaymentError, b64json_decode, b64json_encode, choose_requirement, describe_simulation_error

TOKEN = "CBN5UPGP7GOKTSGQ5NFN2WTZEL2KICCHIPPWRO7YPXXAUZZGULRFWMDD"
OPTION = {
    "scheme": "exact",
    "network": "stellar:testnet",
    "asset": TOKEN,
    "amount": "5000000",
    "payTo": "GAVWTCJHYFLMGLNKNK44T3C3DDJX57BJIXE6445M7RAUY5ELJ423BQFM",
    "maxTimeoutSeconds": 120,
    "extra": {"areFeesSponsored": True},
}


def test_header_round_trip_matches_x402_base64_json():
    value = {"x402Version": 2, "accepts": [OPTION], "note": "ü"}
    assert b64json_decode(b64json_encode(value)) == value


def test_choose_requirement_picks_our_network_and_token():
    other = {**OPTION, "network": "stellar:pubnet"}
    assert choose_requirement({"accepts": [other, OPTION]}, "stellar:testnet", TOKEN, 10_000_000) is OPTION


@pytest.mark.parametrize(
    "option, message",
    [
        ({**OPTION, "network": "eip155:8453"}, "no exact payment"),
        ({**OPTION, "asset": "C" + "A" * 55}, "no exact payment"),
        ({**OPTION, "amount": "50000000"}, "above this agent's limit"),
        ({**OPTION, "amount": "0"}, "invalid amount"),
        ({**OPTION, "extra": {}}, "does not sponsor"),
    ],
)
def test_choose_requirement_refuses(option, message):
    with pytest.raises(PaymentError, match=message):
        choose_requirement({"accepts": [option]}, "stellar:testnet", TOKEN, 10_000_000)


def test_simulation_errors_are_explained():
    assert "trustline" in describe_simulation_error("HostError: trustline entry is missing for account")
    assert "balance is too low" in describe_simulation_error("resulting balance is not within the allowed range")


def _entry(kind):
    """A transfer authorization entry with v1 or v2 address credentials."""
    from stellar_sdk import Keypair, scval
    from stellar_sdk import xdr as x
    from stellar_sdk.address import Address

    payer = Keypair.random().public_key
    creds_inner = x.SorobanAddressCredentials(
        Address(payer).to_xdr_sc_address(), x.Int64(1), x.Uint32(0), scval.to_void()
    )
    t = x.SorobanCredentialsType
    if kind == 1:
        creds = x.SorobanCredentials(t.SOROBAN_CREDENTIALS_ADDRESS, address=creds_inner)
    elif kind == 2:
        creds = x.SorobanCredentials(t.SOROBAN_CREDENTIALS_ADDRESS_V2, address_v2=creds_inner)
    else:
        creds = x.SorobanCredentials(t.SOROBAN_CREDENTIALS_SOURCE_ACCOUNT)
    invocation = x.SorobanAuthorizedInvocation(
        x.SorobanAuthorizedFunction(
            x.SorobanAuthorizedFunctionType.SOROBAN_AUTHORIZED_FUNCTION_TYPE_CONTRACT_FN,
            contract_fn=x.InvokeContractArgs(Address(TOKEN).to_xdr_sc_address(), x.SCSymbol(b"transfer"), []),
        ),
        [],
    )
    return payer, x.SorobanAuthorizationEntry(creds, invocation)


@pytest.mark.parametrize("kind", [1, 2])
def test_auth_address_reads_v1_and_v2_address_credentials(kind):
    from patchwork_agent.x402 import _auth_address

    payer, entry = _entry(kind)
    assert _auth_address(entry) == payer


def test_auth_address_rejects_source_account_credentials():
    from patchwork_agent.x402 import _auth_address

    assert _auth_address(_entry(0)[1]) is None


def test_enter_retries_only_the_unpaid_request(monkeypatch):
    import patchwork_agent.x402 as x402

    monkeypatch.setattr(x402.time, "sleep", lambda s: None)
    monkeypatch.setattr(x402, "build_payment", lambda *a: "XDR")

    class R:
        def __init__(self, status, body=None, headers=None):
            self.status_code, self._body, self.headers, self.text = status, body, headers or {}, ""

        def json(self):
            return self._body

    calls = []

    class Http:
        def post(self, url, headers=None, timeout=None):
            calls.append(bool(headers))
            if headers:  # the paid request fails once: must not be retried
                return R(502, {"error": "settlement failed"})
            if len(calls) < 3:
                return R(500, {"error": "internal error"})
            return R(402, {"x402Version": 2, "accepts": [OPTION], "resource": {"url": url}})

    with pytest.raises(PaymentError, match="502"):
        x402.enter_bounty("http://api.test", 9, None, None, "Test SDF Network ; September 2015", 10_000_000, TOKEN, session=Http())
    assert calls == [False, False, False, True]

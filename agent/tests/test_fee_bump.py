"""Fees past the 32-bit transaction fee field go in a fee bump."""

from stellar_sdk import Account, FeeBumpTransactionEnvelope, Keypair, Network, SorobanDataBuilder, TransactionBuilder, TransactionEnvelope

from patchwork_agent.chain import MAX_TX_FEE, sign_soroban

CONTRACT = "CCQR6CZU4QRHFID4GE7OVZYHJVYBVJEGYHWWYW4UKBNJ6F7O3BQMKWVH"


def prepared(signer: Keypair, resource_fee: int) -> TransactionEnvelope:
    tx = (
        TransactionBuilder(Account(signer.public_key, 1), Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
        .append_invoke_contract_function_op(CONTRACT, "get_bounty", [])
        .set_timeout(60)
        .set_soroban_data(SorobanDataBuilder().set_resource_fee(resource_fee).build())
        .build()
    )
    tx.transaction.fee = 100 + resource_fee  # what prepare_transaction sets
    return tx


def test_a_normal_fee_is_signed_as_is():
    signer = Keypair.random()
    out = sign_soroban(prepared(signer, 12_000), signer, Network.TESTNET_NETWORK_PASSPHRASE)
    assert isinstance(out, TransactionEnvelope)
    assert out.transaction.fee == 12_100
    out.to_xdr()


def test_a_fee_past_32_bits_goes_in_a_fee_bump():
    signer = Keypair.random()
    resource_fee = 15_287_290_834  # create_bounty on testnet, Dec 2026: about 1,529 XLM
    out = sign_soroban(prepared(signer, resource_fee), signer, Network.TESTNET_NETWORK_PASSPHRASE)
    assert isinstance(out, FeeBumpTransactionEnvelope)
    inner = out.transaction.inner_transaction_envelope
    assert inner.transaction.fee == 0
    assert inner.transaction.soroban_data.resource_fee.int64 == resource_fee
    assert out.transaction.fee == resource_fee + 2 * 100 > MAX_TX_FEE
    assert len(inner.signatures) == 1 and len(out.signatures) == 1
    assert FeeBumpTransactionEnvelope.from_xdr(out.to_xdr(), Network.TESTNET_NETWORK_PASSPHRASE).transaction.fee == out.transaction.fee

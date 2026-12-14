extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    BytesN, Env, Event, String,
};

/// 1 USDC with 7 decimals.
pub const USDC: i128 = 10_000_000;
pub const NOW: u64 = 1_765_000_000;

pub struct Setup<'a> {
    pub env: Env,
    pub contract_id: Address,
    pub client: BountyContractClient<'a>,
    pub token: TokenClient<'a>,
    pub admin: Address,
    pub evaluator: Address,
    pub treasury: Address,
    pub owner: Address,
}

pub fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);

    let admin = Address::generate(&env);
    let evaluator = Address::generate(&env);
    let treasury = Address::generate(&env);
    let owner = Address::generate(&env);

    let issuer = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(issuer);
    StellarAssetClient::new(&env, &usdc.address()).mint(&owner, &(1_000 * USDC));

    let contract_id = env.register(
        BountyContract,
        (&admin, &evaluator, &treasury, &usdc.address()),
    );
    let client = BountyContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &usdc.address());

    Setup {
        env,
        contract_id,
        client,
        token,
        admin,
        evaluator,
        treasury,
        owner,
    }
}

pub fn params(env: &Env) -> BountyParams {
    BountyParams {
        reward: 200 * USDC,
        entry_fee: USDC / 2,
        target_score: 8_500,
        max_regression: 200,
        test_hash: BytesN::from_array(env, &[7; 32]),
        model_uri: String::from_str(env, "hf://Qwen/Qwen2.5-0.5B-Instruct"),
        spec_uri: String::from_str(env, "patchwork://specs/sarcasm-v1.json"),
        min_level: 0,
        deadline: NOW + 7 * 24 * 60 * 60,
        owner_pubkey: BytesN::from_array(env, &[9; 32]),
    }
}

#[test]
fn constructor_stores_config() {
    let s = setup();
    let config = s.client.get_config();
    assert_eq!(config.admin, s.admin);
    assert_eq!(config.evaluator, s.evaluator);
    assert_eq!(config.treasury, s.treasury);
    assert_eq!(config.token, s.token.address);
    assert_eq!(s.client.bounty_count(), 0);
}

#[test]
fn create_bounty_locks_reward_and_stores_bounty() {
    let s = setup();
    let p = params(&s.env);

    let id = s.client.create_bounty(&s.owner, &p);

    assert_eq!(id, 1);
    assert_eq!(s.client.bounty_count(), 1);
    assert_eq!(s.token.balance(&s.owner), 800 * USDC);
    assert_eq!(s.token.balance(&s.contract_id), 200 * USDC);

    let b = s.client.get_bounty(&id);
    assert_eq!(b.id, 1);
    assert_eq!(b.owner, s.owner);
    assert_eq!(b.reward, p.reward);
    assert_eq!(b.entry_fee, p.entry_fee);
    assert_eq!(b.target_score, p.target_score);
    assert_eq!(b.max_regression, p.max_regression);
    assert_eq!(b.test_hash, p.test_hash);
    assert_eq!(b.model_uri, p.model_uri);
    assert_eq!(b.spec_uri, p.spec_uri);
    assert_eq!(b.deadline, p.deadline);
    assert_eq!(b.owner_pubkey, p.owner_pubkey);
    assert_eq!(b.created_at, NOW);
    assert_eq!(b.status, Status::Open);
    assert_eq!(b.submission_count, 0);
    assert_eq!(b.winner, None);
}

#[test]
fn create_bounty_requires_owner_auth() {
    let s = setup();
    s.client.create_bounty(&s.owner, &params(&s.env));

    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.owner);
}

#[test]
#[should_panic]
fn create_bounty_without_auth_fails() {
    let s = setup();
    s.env.set_auths(&[]);
    s.client.create_bounty(&s.owner, &params(&s.env));
}

#[test]
fn create_bounty_emits_event() {
    let s = setup();
    let p = params(&s.env);
    let id = s.client.create_bounty(&s.owner, &p);

    let expected = BountyCreated {
        id,
        owner: s.owner.clone(),
        reward: p.reward,
        entry_fee: p.entry_fee,
        target_score: p.target_score,
        deadline: p.deadline,
        test_hash: p.test_hash,
    };
    assert_eq!(
        s.env.events().all().filter_by_contract(&s.contract_id),
        [expected.to_xdr(&s.env, &s.contract_id)]
    );
}

#[test]
fn bounty_ids_increase() {
    let s = setup();
    let p = params(&s.env);
    assert_eq!(s.client.create_bounty(&s.owner, &p), 1);
    assert_eq!(s.client.create_bounty(&s.owner, &p), 2);
    assert_eq!(s.client.create_bounty(&s.owner, &p), 3);
    assert_eq!(s.client.bounty_count(), 3);
    assert_eq!(s.token.balance(&s.contract_id), 600 * USDC);
}

#[test]
fn get_missing_bounty_fails() {
    let s = setup();
    assert_eq!(s.client.try_get_bounty(&42), Err(Ok(Error::BountyNotFound)));
}

#[test]
fn rejects_invalid_params() {
    let s = setup();
    type Change = fn(&mut BountyParams, &Env);
    let cases: [(Change, Error); 9] = [
        (|p, _| p.reward = 0, Error::InvalidReward),
        (|p, _| p.entry_fee = -1, Error::InvalidEntryFee),
        (|p, _| p.target_score = 0, Error::InvalidTargetScore),
        (
            |p, _| p.target_score = MAX_BPS + 1,
            Error::InvalidTargetScore,
        ),
        (
            |p, _| p.max_regression = MAX_BPS + 1,
            Error::InvalidMaxRegression,
        ),
        (
            |p, _| p.deadline = NOW + MIN_DURATION - 1,
            Error::InvalidDeadline,
        ),
        (
            |p, _| p.deadline = NOW + MAX_DURATION + 1,
            Error::InvalidDeadline,
        ),
        (
            |p, e| p.model_uri = String::from_str(e, ""),
            Error::InvalidUri,
        ),
        (
            |p, e| p.spec_uri = String::from_str(e, ""),
            Error::InvalidUri,
        ),
    ];

    for (change, expected) in cases {
        let mut p = params(&s.env);
        change(&mut p, &s.env);
        assert_eq!(
            s.client.try_create_bounty(&s.owner, &p),
            Err(Ok(expected)),
            "expected {:?}",
            expected
        );
    }

    // Nothing was locked or stored.
    assert_eq!(s.client.bounty_count(), 0);
    assert_eq!(s.token.balance(&s.owner), 1_000 * USDC);
}

#[test]
fn accepts_boundary_values() {
    let s = setup();
    let mut p = params(&s.env);
    p.entry_fee = 0;
    p.target_score = MAX_BPS;
    p.max_regression = 0;
    p.deadline = NOW + MIN_DURATION;
    assert_eq!(s.client.create_bounty(&s.owner, &p), 1);

    p.deadline = NOW + MAX_DURATION;
    assert_eq!(s.client.create_bounty(&s.owner, &p), 2);
}

#[test]
fn create_bounty_fails_without_enough_funds() {
    let s = setup();
    let mut p = params(&s.env);
    p.reward = 1_001 * USDC;
    assert!(s.client.try_create_bounty(&s.owner, &p).is_err());
    assert_eq!(s.client.bounty_count(), 0);
}

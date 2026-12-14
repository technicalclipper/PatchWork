#![no_std]
//! Patchwork bounty contract.
//!
//! Holds USDC rewards for model-repair bounties, records sealed fix
//! submissions and evaluator scores, pays the winner and releases the fix
//! key to the owner in the same transaction. See docs/PLAN.md, section 8.

use soroban_sdk::{contract, contractimpl, token, Address, Env};

mod error;
mod events;
mod storage;
mod types;

pub use error::Error;
pub use events::BountyCreated;
pub use types::{Bounty, BountyParams, Config, Status, MAX_BPS};

/// Shortest allowed bounty: 5 minutes (short enough for live demos).
pub const MIN_DURATION: u64 = 5 * 60;
/// Longest allowed bounty: 90 days.
pub const MAX_DURATION: u64 = 90 * 24 * 60 * 60;

#[contract]
pub struct BountyContract;

#[contractimpl]
impl BountyContract {
    /// Runs once at deploy time.
    pub fn __constructor(
        env: Env,
        admin: Address,
        evaluator: Address,
        treasury: Address,
        token: Address,
    ) {
        storage::set_config(
            &env,
            &Config {
                admin,
                evaluator,
                treasury,
                token,
            },
        );
        storage::extend_instance(&env);
    }

    /// Posts a bounty and locks `params.reward` tokens from `owner` in this
    /// contract. Returns the new bounty id.
    pub fn create_bounty(env: Env, owner: Address, params: BountyParams) -> Result<u64, Error> {
        owner.require_auth();
        validate(&env, &params)?;

        let config = storage::get_config(&env);
        token::Client::new(&env, &config.token).transfer(
            &owner,
            &env.current_contract_address(),
            &params.reward,
        );

        let id = storage::next_bounty_id(&env);
        let bounty = Bounty {
            id,
            owner: owner.clone(),
            reward: params.reward,
            entry_fee: params.entry_fee,
            target_score: params.target_score,
            max_regression: params.max_regression,
            test_hash: params.test_hash.clone(),
            model_uri: params.model_uri,
            spec_uri: params.spec_uri,
            min_level: params.min_level,
            deadline: params.deadline,
            owner_pubkey: params.owner_pubkey,
            created_at: env.ledger().timestamp(),
            status: Status::Open,
            submission_count: 0,
            winner: None,
        };
        storage::set_bounty(&env, &bounty);
        storage::extend_instance(&env);

        BountyCreated {
            id,
            owner,
            reward: params.reward,
            entry_fee: params.entry_fee,
            target_score: params.target_score,
            deadline: params.deadline,
            test_hash: params.test_hash,
        }
        .publish(&env);

        Ok(id)
    }

    pub fn get_bounty(env: Env, id: u64) -> Result<Bounty, Error> {
        storage::get_bounty(&env, id)
    }

    /// Number of bounties ever created. Ids run from 1 to this number.
    pub fn bounty_count(env: Env) -> u64 {
        storage::bounty_count(&env)
    }

    pub fn get_config(env: Env) -> Config {
        storage::get_config(&env)
    }
}

fn validate(env: &Env, p: &BountyParams) -> Result<(), Error> {
    if p.reward <= 0 {
        return Err(Error::InvalidReward);
    }
    if p.entry_fee < 0 {
        return Err(Error::InvalidEntryFee);
    }
    if p.target_score == 0 || p.target_score > MAX_BPS {
        return Err(Error::InvalidTargetScore);
    }
    if p.max_regression > MAX_BPS {
        return Err(Error::InvalidMaxRegression);
    }
    let now = env.ledger().timestamp();
    if p.deadline < now.saturating_add(MIN_DURATION)
        || p.deadline > now.saturating_add(MAX_DURATION)
    {
        return Err(Error::InvalidDeadline);
    }
    if p.model_uri.is_empty() || p.spec_uri.is_empty() {
        return Err(Error::InvalidUri);
    }
    Ok(())
}

#[cfg(test)]
mod test;

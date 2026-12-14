#![no_std]
//! Patchwork bounty contract.
//!
//! Holds USDC rewards for model-repair bounties, records entries, sealed fix
//! submissions and evaluator scores, pays the winner and releases the fix
//! key to the owner in the same transaction. See docs/PLAN.md, section 8.
//!
//! Lifecycle:
//!
//! ```text
//! 1. create_bounty    owner locks the reward and commits the test-set hash
//! 2. enter            agent pays the entry fee on-chain, or
//!    register_entry   evaluator registers an entry paid over x402
//! 3. submit_fix       agent submits a sealed fix (max 3 per agent)
//! 4. post_score       evaluator scores each submission
//! 5. settle           after the deadline: pay the best eligible fix and
//!                     release the key, or refund the owner if none
//!    refund           safety valve if the evaluator never settles
//! 6. reveal           publish the test set and salt for audit
//! ```

use soroban_sdk::{
    contract, contractimpl, token, Address, Bytes, BytesN, ContractExecutable, Env, String,
};

mod error;
mod events;
pub mod level;
mod storage;
mod types;

pub use error::Error;
pub use events::{
    BountyCreated, EntryRegistered, FixSubmitted, Refunded, Revealed, ScorePosted, Settled,
};
pub use types::{AgentStats, Bounty, BountyParams, Config, Reveal, Status, Submission, MAX_BPS};

/// Shortest allowed bounty: 5 minutes (short enough for live demos).
pub const MIN_DURATION: u64 = 5 * 60;
/// Longest allowed bounty: 90 days.
pub const MAX_DURATION: u64 = 90 * 24 * 60 * 60;
/// Submissions allowed per agent per bounty (limits probing the hidden test).
pub const MAX_SUBMISSIONS_PER_AGENT: u32 = 3;
/// Submissions allowed per bounty (bounds scoring cost).
pub const MAX_SUBMISSIONS_PER_BOUNTY: u32 = 300;
/// How long after the deadline anyone can refund an unsettled bounty.
pub const REFUND_GRACE: u64 = 3 * 24 * 60 * 60;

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

    // ------------------------------------------------------------------
    // Owner
    // ------------------------------------------------------------------

    /// Posts a bounty and locks `params.reward` tokens from `owner` in this
    /// contract. Returns the new bounty id.
    pub fn create_bounty(env: Env, owner: Address, params: BountyParams) -> Result<u64, Error> {
        owner.require_auth();
        validate(&env, &params)?;

        let config = storage::get_config(&env);
        token::Client::new(&env, &config.token).transfer(
            &owner,
            env.current_contract_address(),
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
            entry_count: 0,
            submission_count: 0,
            scored_count: 0,
            leader: None,
            leader_score: 0,
            winner: None,
            owner_key: None,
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

    /// Publishes where the hidden test set is and the salt, so anyone can
    /// check `sha256(test_set || salt) == test_hash` and re-run scoring.
    /// Allowed for the owner or the evaluator once the bounty is finished.
    pub fn reveal(
        env: Env,
        caller: Address,
        bounty_id: u64,
        test_uri: String,
        salt: BytesN<32>,
    ) -> Result<(), Error> {
        caller.require_auth();
        let bounty = storage::get_bounty(&env, bounty_id)?;
        let config = storage::get_config(&env);
        if caller != bounty.owner && caller != config.evaluator {
            return Err(Error::NotAuthorized);
        }
        if bounty.status == Status::Open {
            return Err(Error::BountyNotFinished);
        }
        if storage::get_reveal(&env, bounty_id).is_some() {
            return Err(Error::AlreadyRevealed);
        }
        if test_uri.is_empty() {
            return Err(Error::InvalidUri);
        }

        storage::set_reveal(
            &env,
            bounty_id,
            &Reveal {
                test_uri: test_uri.clone(),
                salt: salt.clone(),
                revealed_at: env.ledger().timestamp(),
            },
        );
        Revealed {
            bounty_id,
            test_uri,
            salt,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Agents
    // ------------------------------------------------------------------

    /// Enters a bounty, paying the entry fee on-chain to the treasury.
    pub fn enter(env: Env, agent: Address, bounty_id: u64) -> Result<(), Error> {
        agent.require_auth();
        let mut bounty = storage::get_bounty(&env, bounty_id)?;
        check_can_enter(&env, &bounty, &agent)?;

        if bounty.entry_fee > 0 {
            let config = storage::get_config(&env);
            token::Client::new(&env, &config.token).transfer(
                &agent,
                &config.treasury,
                &bounty.entry_fee,
            );
        }
        record_entry(&env, &mut bounty, &agent, true);
        Ok(())
    }

    /// Submits a sealed fix. Returns the submission id within the bounty.
    pub fn submit_fix(
        env: Env,
        agent: Address,
        bounty_id: u64,
        fix_hash: BytesN<32>,
        blob_uri: String,
        sealed_key: Bytes,
    ) -> Result<u32, Error> {
        agent.require_auth();
        let mut bounty = storage::get_bounty(&env, bounty_id)?;
        if !is_open(&env, &bounty) {
            return Err(Error::BountyClosed);
        }
        let used = storage::get_entry(&env, bounty_id, &agent).ok_or(Error::NotEntered)?;
        if used >= MAX_SUBMISSIONS_PER_AGENT {
            return Err(Error::TooManySubmissions);
        }
        if bounty.submission_count >= MAX_SUBMISSIONS_PER_BOUNTY {
            return Err(Error::BountyFull);
        }
        if blob_uri.is_empty() || sealed_key.is_empty() {
            return Err(Error::InvalidSubmission);
        }

        bounty.submission_count += 1;
        let id = bounty.submission_count;
        storage::set_submission(
            &env,
            &Submission {
                bounty_id,
                id,
                agent: agent.clone(),
                fix_hash: fix_hash.clone(),
                blob_uri,
                sealed_key,
                submitted_at: env.ledger().timestamp(),
                score: None,
                regression: None,
                clean: false,
                eligible: false,
            },
        );
        storage::set_bounty(&env, &bounty);
        storage::set_entry(&env, bounty_id, &agent, used + 1);

        let mut stats = storage::get_stats(&env, &agent);
        stats.submissions += 1;
        storage::set_stats(&env, &agent, &stats);

        FixSubmitted {
            bounty_id,
            agent,
            submission_id: id,
            fix_hash,
        }
        .publish(&env);
        Ok(id)
    }

    // ------------------------------------------------------------------
    // Evaluator
    // ------------------------------------------------------------------

    /// Registers an entry whose fee was paid off-chain over x402.
    pub fn register_entry(env: Env, bounty_id: u64, agent: Address) -> Result<(), Error> {
        storage::get_config(&env).evaluator.require_auth();
        let mut bounty = storage::get_bounty(&env, bounty_id)?;
        check_can_enter(&env, &bounty, &agent)?;
        record_entry(&env, &mut bounty, &agent, false);
        Ok(())
    }

    /// Records the hidden-test score and regression for a submission.
    /// `regression` is the drop on the general benchmark in basis points
    /// (negative means the fix improved it).
    pub fn post_score(
        env: Env,
        bounty_id: u64,
        submission_id: u32,
        score: u32,
        regression: i32,
    ) -> Result<(), Error> {
        storage::get_config(&env).evaluator.require_auth();
        let mut bounty = storage::get_bounty(&env, bounty_id)?;
        if bounty.status != Status::Open {
            return Err(Error::BountyNotOpen);
        }
        let mut sub = storage::get_submission(&env, bounty_id, submission_id)?;
        if sub.score.is_some() {
            return Err(Error::AlreadyScored);
        }
        if score > MAX_BPS || regression.unsigned_abs() > MAX_BPS {
            return Err(Error::InvalidScore);
        }

        let clean = regression <= bounty.max_regression as i32;
        let eligible = clean && score >= bounty.target_score;
        sub.score = Some(score);
        sub.regression = Some(regression);
        sub.clean = clean;
        sub.eligible = eligible;
        storage::set_submission(&env, &sub);

        bounty.scored_count += 1;
        if eligible {
            let better = match bounty.leader {
                None => true,
                // Higher score wins; on a tie the earlier submission keeps the lead.
                Some(leader) => {
                    score > bounty.leader_score
                        || (score == bounty.leader_score && submission_id < leader)
                }
            };
            if better {
                bounty.leader = Some(submission_id);
                bounty.leader_score = score;
            }
        }
        storage::set_bounty(&env, &bounty);

        let mut stats = storage::get_stats(&env, &sub.agent);
        stats.scored += 1;
        if clean {
            stats.clean += 1;
        }
        storage::set_stats(&env, &sub.agent, &stats);

        ScorePosted {
            bounty_id,
            agent: sub.agent,
            submission_id,
            score,
            regression,
            clean,
            eligible,
        }
        .publish(&env);
        Ok(())
    }

    /// After the deadline, once every submission is scored: pays the best
    /// eligible fix and stores `owner_key` (the fix key encrypted to the
    /// owner) in the same transaction. With no eligible fix, refunds the
    /// owner and `owner_key` is ignored.
    pub fn settle(env: Env, bounty_id: u64, owner_key: Option<Bytes>) -> Result<(), Error> {
        let config = storage::get_config(&env);
        config.evaluator.require_auth();
        let mut bounty = storage::get_bounty(&env, bounty_id)?;
        if bounty.status != Status::Open {
            return Err(Error::BountyNotOpen);
        }
        if env.ledger().timestamp() < bounty.deadline {
            return Err(Error::DeadlineNotReached);
        }
        if bounty.scored_count < bounty.submission_count {
            return Err(Error::UnscoredSubmissions);
        }

        let Some(winner_id) = bounty.leader else {
            return refund_owner(&env, &config, &mut bounty);
        };
        let key = match owner_key {
            Some(k) if !k.is_empty() => k,
            _ => return Err(Error::MissingOwnerKey),
        };

        let winner = storage::get_submission(&env, bounty_id, winner_id)?;
        token::Client::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &winner.agent,
            &bounty.reward,
        );

        bounty.status = Status::Settled;
        bounty.winner = Some(winner_id);
        bounty.owner_key = Some(key);
        storage::set_bounty(&env, &bounty);

        let mut stats = storage::get_stats(&env, &winner.agent);
        stats.wins += 1;
        stats.earned += bounty.reward;
        storage::set_stats(&env, &winner.agent, &stats);

        Settled {
            bounty_id,
            agent: winner.agent,
            submission_id: winner_id,
            score: bounty.leader_score,
            payout: bounty.reward,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Anyone
    // ------------------------------------------------------------------

    /// Safety valve: if the evaluator hasn't settled REFUND_GRACE seconds
    /// after the deadline, anyone can return the reward to the owner.
    pub fn refund(env: Env, bounty_id: u64) -> Result<(), Error> {
        let config = storage::get_config(&env);
        let mut bounty = storage::get_bounty(&env, bounty_id)?;
        if bounty.status != Status::Open {
            return Err(Error::BountyNotOpen);
        }
        if env.ledger().timestamp() < bounty.deadline.saturating_add(REFUND_GRACE) {
            return Err(Error::RefundTooEarly);
        }
        refund_owner(&env, &config, &mut bounty)
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    pub fn set_evaluator(env: Env, evaluator: Address) {
        let mut config = storage::get_config(&env);
        config.admin.require_auth();
        config.evaluator = evaluator;
        storage::set_config(&env, &config);
    }

    pub fn set_treasury(env: Env, treasury: Address) {
        let mut config = storage::get_config(&env);
        config.admin.require_auth();
        config.treasury = treasury;
        storage::set_config(&env, &config);
    }

    /// Replaces the contract code, keeping all data.
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        storage::get_config(&env).admin.require_auth();
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(new_wasm_hash));
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------

    /// Returns the bounty. Open bounties past their deadline are reported
    /// with status `Scoring`.
    pub fn get_bounty(env: Env, id: u64) -> Result<Bounty, Error> {
        let mut bounty = storage::get_bounty(&env, id)?;
        if bounty.status == Status::Open && env.ledger().timestamp() >= bounty.deadline {
            bounty.status = Status::Scoring;
        }
        Ok(bounty)
    }

    /// Number of bounties ever created. Ids run from 1 to this number.
    pub fn bounty_count(env: Env) -> u64 {
        storage::bounty_count(&env)
    }

    pub fn get_submission(
        env: Env,
        bounty_id: u64,
        submission_id: u32,
    ) -> Result<Submission, Error> {
        storage::get_submission(&env, bounty_id, submission_id)
    }

    /// Submissions the agent has used on this bounty, or None if not entered.
    pub fn get_entry(env: Env, bounty_id: u64, agent: Address) -> Option<u32> {
        storage::get_entry(&env, bounty_id, &agent)
    }

    pub fn get_agent_stats(env: Env, agent: Address) -> AgentStats {
        storage::get_stats(&env, &agent)
    }

    /// Trainer level 0-4 (Apprentice to Patchmaster). See `level.rs`.
    pub fn agent_level(env: Env, agent: Address) -> u32 {
        level::level(&storage::get_stats(&env, &agent))
    }

    pub fn get_reveal(env: Env, bounty_id: u64) -> Option<Reveal> {
        storage::get_reveal(&env, bounty_id)
    }

    pub fn get_config(env: Env) -> Config {
        storage::get_config(&env)
    }
}

// ----------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------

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

/// Open for entries and submissions: not finished and before the deadline.
fn is_open(env: &Env, bounty: &Bounty) -> bool {
    bounty.status == Status::Open && env.ledger().timestamp() < bounty.deadline
}

fn check_can_enter(env: &Env, bounty: &Bounty, agent: &Address) -> Result<(), Error> {
    if !is_open(env, bounty) {
        return Err(Error::BountyClosed);
    }
    if storage::get_entry(env, bounty.id, agent).is_some() {
        return Err(Error::AlreadyEntered);
    }
    if level::level(&storage::get_stats(env, agent)) < bounty.min_level {
        return Err(Error::LevelTooLow);
    }
    Ok(())
}

fn record_entry(env: &Env, bounty: &mut Bounty, agent: &Address, paid_on_chain: bool) {
    storage::set_entry(env, bounty.id, agent, 0);
    bounty.entry_count += 1;
    storage::set_bounty(env, bounty);

    let mut stats = storage::get_stats(env, agent);
    stats.entries += 1;
    storage::set_stats(env, agent, &stats);

    EntryRegistered {
        bounty_id: bounty.id,
        agent: agent.clone(),
        entry_fee: bounty.entry_fee,
        paid_on_chain,
    }
    .publish(env);
}

fn refund_owner(env: &Env, config: &Config, bounty: &mut Bounty) -> Result<(), Error> {
    token::Client::new(env, &config.token).transfer(
        &env.current_contract_address(),
        &bounty.owner,
        &bounty.reward,
    );
    bounty.status = Status::Refunded;
    storage::set_bounty(env, bounty);

    Refunded {
        bounty_id: bounty.id,
        owner: bounty.owner.clone(),
        amount: bounty.reward,
    }
    .publish(env);
    Ok(())
}

#[cfg(test)]
mod test;

#[cfg(test)]
mod test_lifecycle;

use soroban_sdk::{Address, Env, IntoVal, TryFromVal, Val};

use crate::error::Error;
use crate::types::{AgentStats, Bounty, Config, DataKey, Reveal, Submission};

/// About 5 seconds per ledger.
const DAY_IN_LEDGERS: u32 = 17_280;

/// Keep contract settings alive for 30 days after each use.
const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;

/// Keep bounty data alive for 120 days after each write, long enough to
/// cover the longest bounty plus settlement, reveal and audit.
const DATA_BUMP: u32 = 120 * DAY_IN_LEDGERS;
const DATA_THRESHOLD: u32 = DATA_BUMP - DAY_IN_LEDGERS;

pub fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

fn put<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, value: &V) {
    env.storage().persistent().set(key, value);
    env.storage()
        .persistent()
        .extend_ttl(key, DATA_THRESHOLD, DATA_BUMP);
}

fn get<V: TryFromVal<Env, Val>>(env: &Env, key: &DataKey) -> Option<V> {
    env.storage().persistent().get(key)
}

// ---- Config ----

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
}

pub fn get_config(env: &Env) -> Config {
    // Always set in the constructor.
    env.storage().instance().get(&DataKey::Config).unwrap()
}

// ---- Bounties ----

/// Returns the next bounty id and advances the counter. Ids start at 1.
pub fn next_bounty_id(env: &Env) -> u64 {
    let id: u64 = env
        .storage()
        .instance()
        .get(&DataKey::NextBountyId)
        .unwrap_or(1);
    env.storage()
        .instance()
        .set(&DataKey::NextBountyId, &(id + 1));
    id
}

pub fn bounty_count(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get::<_, u64>(&DataKey::NextBountyId)
        .unwrap_or(1)
        - 1
}

pub fn set_bounty(env: &Env, bounty: &Bounty) {
    put(env, &DataKey::Bounty(bounty.id), bounty);
}

pub fn get_bounty(env: &Env, id: u64) -> Result<Bounty, Error> {
    get(env, &DataKey::Bounty(id)).ok_or(Error::BountyNotFound)
}

// ---- Submissions ----

pub fn set_submission(env: &Env, s: &Submission) {
    put(env, &DataKey::Submission(s.bounty_id, s.id), s);
}

pub fn get_submission(env: &Env, bounty_id: u64, id: u32) -> Result<Submission, Error> {
    get(env, &DataKey::Submission(bounty_id, id)).ok_or(Error::SubmissionNotFound)
}

// ---- Entries: (bounty, agent) -> submissions used ----

pub fn get_entry(env: &Env, bounty_id: u64, agent: &Address) -> Option<u32> {
    get(env, &DataKey::Entry(bounty_id, agent.clone()))
}

pub fn set_entry(env: &Env, bounty_id: u64, agent: &Address, used: u32) {
    put(env, &DataKey::Entry(bounty_id, agent.clone()), &used);
}

// ---- Agent stats ----

pub fn get_stats(env: &Env, agent: &Address) -> AgentStats {
    get(env, &DataKey::Agent(agent.clone())).unwrap_or_default()
}

pub fn set_stats(env: &Env, agent: &Address, stats: &AgentStats) {
    put(env, &DataKey::Agent(agent.clone()), stats);
}

// ---- Reveals ----

pub fn get_reveal(env: &Env, bounty_id: u64) -> Option<Reveal> {
    get(env, &DataKey::Reveal(bounty_id))
}

pub fn set_reveal(env: &Env, bounty_id: u64, reveal: &Reveal) {
    put(env, &DataKey::Reveal(bounty_id), reveal);
}

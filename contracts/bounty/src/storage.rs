use soroban_sdk::Env;

use crate::error::Error;
use crate::types::{Bounty, Config, DataKey};

/// About 5 seconds per ledger.
const DAY_IN_LEDGERS: u32 = 17_280;

/// Keep contract settings alive for 30 days after each use.
const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;

/// Keep each bounty alive for 120 days after each write, long enough to
/// cover the longest bounty plus settlement, reveal and audit.
const BOUNTY_BUMP: u32 = 120 * DAY_IN_LEDGERS;
const BOUNTY_THRESHOLD: u32 = BOUNTY_BUMP - DAY_IN_LEDGERS;

pub fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
}

pub fn get_config(env: &Env) -> Config {
    // Always set in the constructor.
    env.storage().instance().get(&DataKey::Config).unwrap()
}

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
    let key = DataKey::Bounty(bounty.id);
    env.storage().persistent().set(&key, bounty);
    env.storage()
        .persistent()
        .extend_ttl(&key, BOUNTY_THRESHOLD, BOUNTY_BUMP);
}

pub fn get_bounty(env: &Env, id: u64) -> Result<Bounty, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Bounty(id))
        .ok_or(Error::BountyNotFound)
}

//! Events read by the indexer and used to compute reputation.
//! The first topic of each event is the struct name in snake_case.

use soroban_sdk::{contractevent, Address, BytesN, String};

/// An owner posted a bounty and the reward is locked.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyCreated {
    #[topic]
    pub id: u64,
    #[topic]
    pub owner: Address,
    pub reward: i128,
    pub entry_fee: i128,
    pub target_score: u32,
    pub deadline: u64,
    pub test_hash: BytesN<32>,
}

/// An agent entered a bounty. `paid_on_chain` is false when the fee was
/// paid over x402 and the entry was registered by the evaluator.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryRegistered {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub agent: Address,
    pub entry_fee: i128,
    pub paid_on_chain: bool,
}

/// An agent submitted a sealed fix.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FixSubmitted {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub agent: Address,
    pub submission_id: u32,
    pub fix_hash: BytesN<32>,
}

/// The evaluator scored a submission.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScorePosted {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub agent: Address,
    pub submission_id: u32,
    pub score: u32,
    pub regression: i32,
    pub clean: bool,
    pub eligible: bool,
}

/// The winner was paid and the fix key released to the owner.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settled {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub agent: Address,
    pub submission_id: u32,
    pub score: u32,
    pub payout: i128,
}

/// The reward went back to the owner (no winning fix).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Refunded {
    #[topic]
    pub bounty_id: u64,
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

/// The hidden test set was published for audit.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Revealed {
    #[topic]
    pub bounty_id: u64,
    pub test_uri: String,
    pub salt: BytesN<32>,
}

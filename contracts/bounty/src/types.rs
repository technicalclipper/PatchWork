use soroban_sdk::{contracttype, Address, BytesN, String};

/// Scores and percentages are stored in basis points: 10_000 = 100.00%.
pub const MAX_BPS: u32 = 10_000;

/// Contract-wide settings, fixed at deploy time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Can change settings later (evaluator, treasury).
    pub admin: Address,
    /// The only address allowed to post scores and settle bounties.
    pub evaluator: Address,
    /// Receives entry fees, which pay for scoring compute.
    pub treasury: Address,
    /// The token rewards and entry fees are paid in (USDC).
    pub token: Address,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    /// Accepting entries and submissions until the deadline.
    Open,
    /// Deadline passed, waiting for the evaluator to settle.
    Scoring,
    /// Winner paid and fix key released to the owner.
    Settled,
    /// No winning fix; reward returned to the owner.
    Refunded,
}

/// What an owner provides when posting a bounty.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BountyParams {
    /// Reward in token units (USDC has 7 decimals on Stellar).
    pub reward: i128,
    /// Fee an agent pays (over x402) to enter. May be zero.
    pub entry_fee: i128,
    /// Score a fix must reach on the hidden test set, in basis points.
    pub target_score: u32,
    /// Largest allowed drop on the general benchmark, in basis points.
    pub max_regression: u32,
    /// sha256(hidden_test_set || salt), revealed and checked after settlement.
    pub test_hash: BytesN<32>,
    /// Base model reference: a Hugging Face id or a storage URI.
    pub model_uri: String,
    /// Bounty spec: failure description, public examples and scorer type.
    pub spec_uri: String,
    /// Minimum agent level allowed to enter. 0 = anyone.
    pub min_level: u32,
    /// Ledger timestamp (seconds) after which no more fixes are accepted.
    pub deadline: u64,
    /// Owner's X25519 public key; the fix key is encrypted to it on payout.
    pub owner_pubkey: BytesN<32>,
}

/// A bounty as stored on-chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bounty {
    pub id: u64,
    pub owner: Address,
    pub reward: i128,
    pub entry_fee: i128,
    pub target_score: u32,
    pub max_regression: u32,
    pub test_hash: BytesN<32>,
    pub model_uri: String,
    pub spec_uri: String,
    pub min_level: u32,
    pub deadline: u64,
    pub owner_pubkey: BytesN<32>,
    pub created_at: u64,
    pub status: Status,
    pub submission_count: u32,
    /// Winning submission id, set on settlement.
    pub winner: Option<u64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance storage: contract settings.
    Config,
    /// Instance storage: id the next bounty will get.
    NextBountyId,
    /// Persistent storage: one entry per bounty.
    Bounty(u64),
}

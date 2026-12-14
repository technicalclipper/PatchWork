use soroban_sdk::{contracttype, Address, Bytes, BytesN, String};

/// Scores and percentages are stored in basis points: 10_000 = 100.00%.
pub const MAX_BPS: u32 = 10_000;

/// Contract-wide settings, fixed at deploy time (admin can rotate some).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Can rotate the evaluator and treasury and upgrade the contract.
    pub admin: Address,
    /// The Patchwork service: the only address allowed to register paid
    /// x402 entries, post scores and settle bounties.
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
    /// Deadline passed, waiting for the evaluator to settle. Never stored:
    /// `get_bounty` reports it for open bounties past their deadline.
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
    /// Fee an agent pays to enter. May be zero.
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
    /// Number of agents that entered.
    pub entry_count: u32,
    /// Submissions are numbered 1..=submission_count within the bounty.
    pub submission_count: u32,
    pub scored_count: u32,
    /// Best eligible submission so far (score >= target and regression
    /// within the limit). Ties go to the earlier submission.
    pub leader: Option<u32>,
    pub leader_score: u32,
    /// Winning submission, set on settlement.
    pub winner: Option<u32>,
    /// Fix decryption key encrypted to `owner_pubkey`, set on settlement.
    pub owner_key: Option<Bytes>,
}

/// A sealed fix submitted by an agent.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Submission {
    pub bounty_id: u64,
    /// 1-based index within the bounty.
    pub id: u32,
    pub agent: Address,
    /// sha256 of the plaintext fix (e.g. the LoRA adapter archive).
    pub fix_hash: BytesN<32>,
    /// Where the encrypted fix is stored.
    pub blob_uri: String,
    /// The fix's symmetric key, encrypted to the evaluator.
    pub sealed_key: Bytes,
    pub submitted_at: u64,
    /// Hidden-test score in basis points, set by the evaluator.
    pub score: Option<u32>,
    /// Drop on the general benchmark in basis points (negative = improved).
    pub regression: Option<i32>,
    /// Regression within the bounty's limit.
    pub clean: bool,
    /// Clean and score >= target: can win.
    pub eligible: bool,
}

/// Running totals per agent, used for reputation and levels.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AgentStats {
    /// Bounties entered.
    pub entries: u32,
    pub submissions: u32,
    /// Submissions the evaluator has scored.
    pub scored: u32,
    /// Scored submissions that passed the regression check.
    pub clean: u32,
    /// Bounties won and paid.
    pub wins: u32,
    /// Total rewards earned, in token units.
    pub earned: i128,
}

/// Published after settlement so anyone can check the test-set commitment.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reveal {
    pub test_uri: String,
    pub salt: BytesN<32>,
    pub revealed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance: contract settings.
    Config,
    /// Instance: id the next bounty will get.
    NextBountyId,
    /// Persistent: one entry per bounty.
    Bounty(u64),
    /// Persistent: (bounty id, submission id) -> Submission.
    Submission(u64, u32),
    /// Persistent: (bounty id, agent) -> submissions used.
    Entry(u64, Address),
    /// Persistent: agent -> AgentStats.
    Agent(Address),
    /// Persistent: bounty id -> Reveal.
    Reveal(u64),
}

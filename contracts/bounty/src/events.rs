use soroban_sdk::{contractevent, Address, BytesN};

/// Emitted when an owner posts a bounty and the reward is locked.
/// Topics: ["bounty_created", id, owner]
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

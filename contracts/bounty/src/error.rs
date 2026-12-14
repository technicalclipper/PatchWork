use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// No bounty with this id.
    BountyNotFound = 1,
    /// Reward must be greater than zero.
    InvalidReward = 2,
    /// Entry fee must be zero or more.
    InvalidEntryFee = 3,
    /// Target score must be between 1 and 10_000 basis points.
    InvalidTargetScore = 4,
    /// Max regression must be between 0 and 10_000 basis points.
    InvalidMaxRegression = 5,
    /// Deadline must be at least MIN_DURATION and at most MAX_DURATION from now.
    InvalidDeadline = 6,
    /// Model and spec URIs must not be empty.
    InvalidUri = 7,
}

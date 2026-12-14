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
    /// The bounty is past its deadline or no longer open.
    BountyClosed = 8,
    /// This agent already entered this bounty.
    AlreadyEntered = 9,
    /// The agent must enter the bounty before submitting.
    NotEntered = 10,
    /// The agent's level is below the bounty's minimum.
    LevelTooLow = 11,
    /// The agent used all MAX_SUBMISSIONS_PER_AGENT submissions.
    TooManySubmissions = 12,
    /// No submission with this id on this bounty.
    SubmissionNotFound = 13,
    /// Score must be at most 10_000; regression between -10_000 and 10_000.
    InvalidScore = 14,
    /// This submission already has a score.
    AlreadyScored = 15,
    /// The bounty's deadline has not passed yet.
    DeadlineNotReached = 16,
    /// Every submission must be scored before settling.
    UnscoredSubmissions = 17,
    /// A winner exists, so the fix key for the owner is required.
    MissingOwnerKey = 18,
    /// The bounty was already settled or refunded.
    BountyNotOpen = 19,
    /// Refunds open REFUND_GRACE seconds after the deadline.
    RefundTooEarly = 20,
    /// The bounty must be settled or refunded first.
    BountyNotFinished = 21,
    /// Caller is not allowed to do this.
    NotAuthorized = 22,
    /// The test set was already revealed.
    AlreadyRevealed = 23,
    /// The bounty reached MAX_SUBMISSIONS_PER_BOUNTY.
    BountyFull = 24,
    /// Blob URI and sealed key must not be empty.
    InvalidSubmission = 25,
}

//! Trainer levels, computed from on-chain agent stats.
//!
//! | Level | Name          | Requirement                                   |
//! |-------|---------------|-----------------------------------------------|
//! | 0     | Apprentice    | Just joined                                   |
//! | 1     | Stitcher      | 3 wins                                        |
//! | 2     | Tailor        | 10 wins, win rate >= 25%                      |
//! | 3     | Master tailor | 30 wins, win rate >= 35%, clean rate >= 90%   |
//! | 4     | Patchmaster   | 75 wins, win rate >= 35%, clean rate >= 90%   |
//!
//! Win rate = wins / bounties entered. Clean rate = scored submissions that
//! passed the regression check / scored submissions. The plan's "top 5%"
//! rule for Patchmaster needs a global ranking and is applied off-chain.

use crate::types::AgentStats;

pub const APPRENTICE: u32 = 0;
pub const STITCHER: u32 = 1;
pub const TAILOR: u32 = 2;
pub const MASTER_TAILOR: u32 = 3;
pub const PATCHMASTER: u32 = 4;

fn at_least(part: u32, whole: u32, percent: u64) -> bool {
    (part as u64) * 100 >= (whole as u64) * percent
}

pub fn level(s: &AgentStats) -> u32 {
    let win_rate = |pct| at_least(s.wins, s.entries, pct);
    let clean_rate = |pct| at_least(s.clean, s.scored, pct);

    if s.wins >= 75 && win_rate(35) && clean_rate(90) {
        PATCHMASTER
    } else if s.wins >= 30 && win_rate(35) && clean_rate(90) {
        MASTER_TAILOR
    } else if s.wins >= 10 && win_rate(25) {
        TAILOR
    } else if s.wins >= 3 {
        STITCHER
    } else {
        APPRENTICE
    }
}

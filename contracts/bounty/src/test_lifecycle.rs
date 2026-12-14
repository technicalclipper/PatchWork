//! Tests for entries, submissions, scoring, settlement, refunds, reveals,
//! agent stats, levels and admin functions.

extern crate std;

use super::*;
use crate::test::{params, setup, Setup, NOW, USDC};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::StellarAssetClient,
    Bytes, BytesN, String,
};

const WEEK: u64 = 7 * 24 * 60 * 60;

// ---------------------------------------------------------------- helpers

fn new_agent(s: &Setup) -> Address {
    let agent = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.token.address).mint(&agent, &(10 * USDC));
    agent
}

fn new_bounty(s: &Setup) -> u64 {
    s.client.create_bounty(&s.owner, &params(&s.env))
}

fn submit(s: &Setup, agent: &Address, bounty_id: u64) -> u32 {
    s.client.submit_fix(
        agent,
        &bounty_id,
        &BytesN::from_array(&s.env, &[1; 32]),
        &String::from_str(&s.env, "patchwork://fixes/sealed.bin"),
        &Bytes::from_array(&s.env, &[2; 48]),
    )
}

fn owner_key(s: &Setup) -> Option<Bytes> {
    Some(Bytes::from_array(&s.env, &[3; 48]))
}

fn past_deadline(s: &Setup) {
    s.env.ledger().set_timestamp(NOW + WEEK);
}

/// Runs a whole bounty that `agent` wins. Restores the clock afterwards.
fn win_bounty(s: &Setup, agent: &Address) {
    let now = s.env.ledger().timestamp();
    let mut p = params(&s.env);
    p.deadline = now + WEEK;
    let id = s.client.create_bounty(&s.owner, &p);
    s.client.enter(agent, &id);
    let sub = submit(s, agent, id);
    s.client.post_score(&id, &sub, &9_000, &0);
    s.env.ledger().set_timestamp(now + WEEK);
    s.client.settle(&id, &owner_key(s));
    s.env.ledger().set_timestamp(now);
}

// ---------------------------------------------------------------- entries

#[test]
fn enter_pays_fee_to_treasury() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);

    s.client.enter(&agent, &id);
    // auths() reflects the most recent call, so check it first.
    assert_eq!(s.env.auths()[0].0, agent);

    assert_eq!(s.token.balance(&s.treasury), USDC / 2);
    assert_eq!(s.token.balance(&agent), 10 * USDC - USDC / 2);
    assert_eq!(s.client.get_entry(&id, &agent), Some(0));
    assert_eq!(s.client.get_bounty(&id).entry_count, 1);
    assert_eq!(s.client.get_agent_stats(&agent).entries, 1);
}

#[test]
fn enter_with_zero_fee_moves_no_money() {
    let s = setup();
    let mut p = params(&s.env);
    p.entry_fee = 0;
    let id = s.client.create_bounty(&s.owner, &p);
    let agent = new_agent(&s);

    s.client.enter(&agent, &id);

    assert_eq!(s.token.balance(&s.treasury), 0);
    assert_eq!(s.token.balance(&agent), 10 * USDC);
}

#[test]
fn register_entry_is_for_x402_entries_by_evaluator() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = Address::generate(&s.env); // no USDC needed: paid off-chain

    s.client.register_entry(&id, &agent);

    assert_eq!(s.env.auths()[0].0, s.evaluator);
    assert_eq!(s.client.get_entry(&id, &agent), Some(0));
    assert_eq!(s.token.balance(&s.treasury), 0);
}

#[test]
fn cannot_enter_twice() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);

    assert_eq!(
        s.client.try_enter(&agent, &id),
        Err(Ok(Error::AlreadyEntered))
    );
    assert_eq!(
        s.client.try_register_entry(&id, &agent),
        Err(Ok(Error::AlreadyEntered))
    );
}

#[test]
fn cannot_enter_after_deadline() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    past_deadline(&s);

    assert_eq!(
        s.client.try_enter(&agent, &id),
        Err(Ok(Error::BountyClosed))
    );
}

#[test]
fn cannot_enter_missing_bounty() {
    let s = setup();
    let agent = new_agent(&s);
    assert_eq!(
        s.client.try_enter(&agent, &9),
        Err(Ok(Error::BountyNotFound))
    );
}

#[test]
fn min_level_blocks_new_agents_and_admits_stitchers() {
    let s = setup();
    let mut p = params(&s.env);
    p.min_level = level::STITCHER;
    let gated = s.client.create_bounty(&s.owner, &p);

    let agent = new_agent(&s);
    assert_eq!(
        s.client.try_enter(&agent, &gated),
        Err(Ok(Error::LevelTooLow))
    );

    for _ in 0..3 {
        win_bounty(&s, &agent);
    }
    assert_eq!(s.client.agent_level(&agent), level::STITCHER);
    s.client.enter(&agent, &gated);
}

// ---------------------------------------------------------------- submissions

#[test]
fn submit_fix_records_sealed_submission() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);

    let sub_id = submit(&s, &agent, id);

    assert_eq!(sub_id, 1);
    let sub = s.client.get_submission(&id, &sub_id);
    assert_eq!(sub.agent, agent);
    assert_eq!(sub.fix_hash, BytesN::from_array(&s.env, &[1; 32]));
    assert_eq!(sub.submitted_at, NOW);
    assert_eq!(sub.score, None);
    assert!(!sub.eligible);
    assert_eq!(s.client.get_bounty(&id).submission_count, 1);
    assert_eq!(s.client.get_entry(&id, &agent), Some(1));
    assert_eq!(s.client.get_agent_stats(&agent).submissions, 1);
}

#[test]
fn submit_requires_entry() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    let r = s.client.try_submit_fix(
        &agent,
        &id,
        &BytesN::from_array(&s.env, &[1; 32]),
        &String::from_str(&s.env, "patchwork://fixes/x.bin"),
        &Bytes::from_array(&s.env, &[2; 48]),
    );
    assert_eq!(r, Err(Ok(Error::NotEntered)));
}

#[test]
fn submit_limited_to_three_per_agent() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);

    assert_eq!(submit(&s, &agent, id), 1);
    assert_eq!(submit(&s, &agent, id), 2);
    assert_eq!(submit(&s, &agent, id), 3);
    let r = s.client.try_submit_fix(
        &agent,
        &id,
        &BytesN::from_array(&s.env, &[1; 32]),
        &String::from_str(&s.env, "patchwork://fixes/x.bin"),
        &Bytes::from_array(&s.env, &[2; 48]),
    );
    assert_eq!(r, Err(Ok(Error::TooManySubmissions)));
}

#[test]
fn submit_rejected_after_deadline_and_when_empty() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);

    let empty = s.client.try_submit_fix(
        &agent,
        &id,
        &BytesN::from_array(&s.env, &[1; 32]),
        &String::from_str(&s.env, ""),
        &Bytes::from_array(&s.env, &[2; 48]),
    );
    assert_eq!(empty, Err(Ok(Error::InvalidSubmission)));

    past_deadline(&s);
    let late = s.client.try_submit_fix(
        &agent,
        &id,
        &BytesN::from_array(&s.env, &[1; 32]),
        &String::from_str(&s.env, "patchwork://fixes/x.bin"),
        &Bytes::from_array(&s.env, &[2; 48]),
    );
    assert_eq!(late, Err(Ok(Error::BountyClosed)));
}

// ---------------------------------------------------------------- scoring

#[test]
fn post_score_records_result_and_leader() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);
    let sub = submit(&s, &agent, id);

    s.client.post_score(&id, &sub, &9_120, &-30);

    assert_eq!(s.env.auths()[0].0, s.evaluator);
    let scored = s.client.get_submission(&id, &sub);
    assert_eq!(scored.score, Some(9_120));
    assert_eq!(scored.regression, Some(-30));
    assert!(scored.clean);
    assert!(scored.eligible);
    let b = s.client.get_bounty(&id);
    assert_eq!(b.scored_count, 1);
    assert_eq!(b.leader, Some(sub));
    assert_eq!(b.leader_score, 9_120);
    let stats = s.client.get_agent_stats(&agent);
    assert_eq!((stats.scored, stats.clean), (1, 1));
}

#[test]
fn score_below_target_or_with_regression_is_not_eligible() {
    let s = setup();
    let id = new_bounty(&s); // target 8_500, max regression 200
    let a = new_agent(&s);
    s.client.enter(&a, &id);
    let low = submit(&s, &a, id);
    let regressed = submit(&s, &a, id);
    let edge = submit(&s, &a, id);

    s.client.post_score(&id, &low, &8_499, &0);
    s.client.post_score(&id, &regressed, &9_900, &201);
    s.client.post_score(&id, &edge, &8_500, &200);

    let low = s.client.get_submission(&id, &low);
    assert!(low.clean && !low.eligible);
    let regressed = s.client.get_submission(&id, &regressed);
    assert!(!regressed.clean && !regressed.eligible);
    let edge_sub = s.client.get_submission(&id, &edge);
    assert!(edge_sub.clean && edge_sub.eligible);

    assert_eq!(s.client.get_bounty(&id).leader, Some(edge));
    let stats = s.client.get_agent_stats(&a);
    assert_eq!((stats.scored, stats.clean), (3, 2));
}

#[test]
fn post_score_rejects_bad_input() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);
    let sub = submit(&s, &agent, id);

    assert_eq!(
        s.client.try_post_score(&id, &sub, &(MAX_BPS + 1), &0),
        Err(Ok(Error::InvalidScore))
    );
    assert_eq!(
        s.client.try_post_score(&id, &sub, &9_000, &-10_001),
        Err(Ok(Error::InvalidScore))
    );
    assert_eq!(
        s.client.try_post_score(&id, &7, &9_000, &0),
        Err(Ok(Error::SubmissionNotFound))
    );
    s.client.post_score(&id, &sub, &9_000, &0);
    assert_eq!(
        s.client.try_post_score(&id, &sub, &9_500, &0),
        Err(Ok(Error::AlreadyScored))
    );
}

#[test]
fn scoring_allowed_after_deadline_until_settled() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);
    let sub = submit(&s, &agent, id);
    past_deadline(&s);

    assert_eq!(s.client.get_bounty(&id).status, Status::Scoring);
    s.client.post_score(&id, &sub, &9_000, &0);
}

// ---------------------------------------------------------------- settlement

#[test]
fn settle_pays_best_eligible_fix_and_releases_key() {
    let s = setup();
    let id = new_bounty(&s);
    let a = new_agent(&s);
    let b = new_agent(&s);
    let c = new_agent(&s);
    for agent in [&a, &b, &c] {
        s.client.enter(agent, &id);
    }
    let sa = submit(&s, &a, id);
    let sb = submit(&s, &b, id);
    let sc = submit(&s, &c, id);
    s.client.post_score(&id, &sa, &9_500, &500); // best score, but regressed
    s.client.post_score(&id, &sb, &8_800, &100); // best eligible
    s.client.post_score(&id, &sc, &8_600, &0);

    past_deadline(&s);
    s.client.settle(&id, &owner_key(&s));

    assert_eq!(s.env.auths()[0].0, s.evaluator);
    assert_eq!(s.token.balance(&b), 10 * USDC - USDC / 2 + 200 * USDC);
    assert_eq!(s.token.balance(&s.contract_id), 0);
    let bounty = s.client.get_bounty(&id);
    assert_eq!(bounty.status, Status::Settled);
    assert_eq!(bounty.winner, Some(sb));
    assert_eq!(bounty.owner_key, owner_key(&s));
    let stats = s.client.get_agent_stats(&b);
    assert_eq!((stats.wins, stats.earned), (1, 200 * USDC));
    assert_eq!(s.client.get_agent_stats(&a).wins, 0);
}

#[test]
fn settle_tie_goes_to_earlier_submission() {
    let s = setup();
    let id = new_bounty(&s);
    let a = new_agent(&s);
    let b = new_agent(&s);
    s.client.enter(&a, &id);
    s.client.enter(&b, &id);
    let first = submit(&s, &a, id);
    let second = submit(&s, &b, id);
    // Scored out of order: the earlier submission still wins the tie.
    s.client.post_score(&id, &second, &9_000, &0);
    s.client.post_score(&id, &first, &9_000, &0);

    past_deadline(&s);
    s.client.settle(&id, &owner_key(&s));

    assert_eq!(s.client.get_bounty(&id).winner, Some(first));
    assert_eq!(s.client.get_agent_stats(&a).wins, 1);
}

#[test]
fn settle_without_eligible_fix_refunds_owner() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);
    let sub = submit(&s, &agent, id);
    s.client.post_score(&id, &sub, &8_000, &0);

    past_deadline(&s);
    s.client.settle(&id, &None);

    let bounty = s.client.get_bounty(&id);
    assert_eq!(bounty.status, Status::Refunded);
    assert_eq!(bounty.winner, None);
    assert_eq!(s.token.balance(&s.owner), 1_000 * USDC);
    assert_eq!(s.token.balance(&s.contract_id), 0);
}

#[test]
fn settle_with_no_submissions_refunds_owner() {
    let s = setup();
    let id = new_bounty(&s);
    past_deadline(&s);
    s.client.settle(&id, &None);
    assert_eq!(s.client.get_bounty(&id).status, Status::Refunded);
    assert_eq!(s.token.balance(&s.owner), 1_000 * USDC);
}

#[test]
fn settle_preconditions() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);
    let sub = submit(&s, &agent, id);

    assert_eq!(
        s.client.try_settle(&id, &owner_key(&s)),
        Err(Ok(Error::DeadlineNotReached))
    );
    past_deadline(&s);
    assert_eq!(
        s.client.try_settle(&id, &owner_key(&s)),
        Err(Ok(Error::UnscoredSubmissions))
    );
    s.client.post_score(&id, &sub, &9_000, &0);
    assert_eq!(
        s.client.try_settle(&id, &None),
        Err(Ok(Error::MissingOwnerKey))
    );
    assert_eq!(
        s.client.try_settle(&id, &Some(Bytes::new(&s.env))),
        Err(Ok(Error::MissingOwnerKey))
    );

    s.client.settle(&id, &owner_key(&s));
    assert_eq!(
        s.client.try_settle(&id, &owner_key(&s)),
        Err(Ok(Error::BountyNotOpen))
    );
    assert_eq!(
        s.client.try_post_score(&id, &sub, &9_000, &0),
        Err(Ok(Error::BountyNotOpen))
    );
}

// ---------------------------------------------------------------- refund

#[test]
fn refund_only_after_grace_period() {
    let s = setup();
    let id = new_bounty(&s);
    let deadline = params(&s.env).deadline;

    s.env.ledger().set_timestamp(deadline + REFUND_GRACE - 1);
    assert_eq!(s.client.try_refund(&id), Err(Ok(Error::RefundTooEarly)));

    s.env.ledger().set_timestamp(deadline + REFUND_GRACE);
    s.client.refund(&id);
    assert_eq!(s.client.get_bounty(&id).status, Status::Refunded);
    assert_eq!(s.token.balance(&s.owner), 1_000 * USDC);

    assert_eq!(s.client.try_refund(&id), Err(Ok(Error::BountyNotOpen)));
    assert_eq!(
        s.client.try_settle(&id, &None),
        Err(Ok(Error::BountyNotOpen))
    );
}

// ---------------------------------------------------------------- reveal

#[test]
fn reveal_after_settlement_by_owner() {
    let s = setup();
    let id = new_bounty(&s);
    let uri = String::from_str(&s.env, "patchwork://tests/sarcasm-hidden.jsonl");
    let salt = BytesN::from_array(&s.env, &[5; 32]);

    assert_eq!(
        s.client.try_reveal(&s.owner, &id, &uri, &salt),
        Err(Ok(Error::BountyNotFinished))
    );

    past_deadline(&s);
    s.client.settle(&id, &None);

    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client.try_reveal(&stranger, &id, &uri, &salt),
        Err(Ok(Error::NotAuthorized))
    );

    s.client.reveal(&s.owner, &id, &uri, &salt);
    let r = s.client.get_reveal(&id).unwrap();
    assert_eq!(r.test_uri, uri);
    assert_eq!(r.salt, salt);

    assert_eq!(
        s.client.try_reveal(&s.evaluator, &id, &uri, &salt),
        Err(Ok(Error::AlreadyRevealed))
    );
}

#[test]
fn evaluator_can_reveal() {
    let s = setup();
    let id = new_bounty(&s);
    past_deadline(&s);
    s.client.settle(&id, &None);
    s.client.reveal(
        &s.evaluator,
        &id,
        &String::from_str(&s.env, "patchwork://tests/t.jsonl"),
        &BytesN::from_array(&s.env, &[5; 32]),
    );
    assert!(s.client.get_reveal(&id).is_some());
}

// ---------------------------------------------------------------- levels

fn stats(entries: u32, scored: u32, clean: u32, wins: u32) -> AgentStats {
    AgentStats {
        entries,
        submissions: scored,
        scored,
        clean,
        wins,
        earned: 0,
    }
}

#[test]
fn levels_follow_the_plan_thresholds() {
    use level::*;
    assert_eq!(level(&AgentStats::default()), APPRENTICE);
    assert_eq!(level(&stats(10, 10, 10, 2)), APPRENTICE);
    assert_eq!(level(&stats(100, 100, 100, 3)), STITCHER);
    // Tailor needs a 25% win rate.
    assert_eq!(level(&stats(40, 40, 40, 10)), TAILOR);
    assert_eq!(level(&stats(41, 41, 41, 10)), STITCHER);
    // Master tailor needs 35% win rate and 90% clean rate.
    assert_eq!(level(&stats(85, 100, 90, 30)), MASTER_TAILOR);
    assert_eq!(level(&stats(85, 100, 89, 30)), TAILOR);
    assert_eq!(level(&stats(86, 100, 90, 30)), TAILOR);
    assert_eq!(level(&stats(200, 200, 200, 75)), PATCHMASTER);
}

// ---------------------------------------------------------------- admin

#[test]
fn admin_can_rotate_evaluator_and_treasury() {
    let s = setup();
    let new_eval = Address::generate(&s.env);
    let new_treasury = Address::generate(&s.env);

    s.client.set_evaluator(&new_eval);
    assert_eq!(s.env.auths()[0].0, s.admin);
    s.client.set_treasury(&new_treasury);
    assert_eq!(s.env.auths()[0].0, s.admin);

    let config = s.client.get_config();
    assert_eq!(config.evaluator, new_eval);
    assert_eq!(config.treasury, new_treasury);
}

#[test]
#[should_panic]
fn set_evaluator_requires_admin() {
    let s = setup();
    s.env.set_auths(&[]);
    s.client.set_evaluator(&Address::generate(&s.env));
}

#[test]
#[should_panic]
fn post_score_requires_evaluator() {
    let s = setup();
    let id = new_bounty(&s);
    let agent = new_agent(&s);
    s.client.enter(&agent, &id);
    let sub = submit(&s, &agent, id);
    s.env.set_auths(&[]);
    s.client.post_score(&id, &sub, &9_000, &0);
}

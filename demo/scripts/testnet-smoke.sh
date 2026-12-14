#!/usr/bin/env bash
# Runs one full bounty on testnet against the deployed contract:
# create -> enter -> submit -> score -> (wait for deadline) -> settle -> reveal.
#
# Needs the Stellar CLI identities pw-owner, pw-agent, pw-evaluator and the
# contract aliases patchwork-bounty and pwusd (see AGENTS.md).
#
# Usage: bash demo/scripts/testnet-smoke.sh
set -euo pipefail

NET="--network testnet"
C="patchwork-bounty"
DURATION=${DURATION:-360}   # seconds until the deadline (contract minimum is 300, plus margin)

addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
# Current ledger time from Horizon (local clocks can drift; the contract uses ledger time).
chain_now() {
  local t
  t=$(curl -s "https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1" \
    | grep -o '"closed_at": *"[^"]*"' | head -1 | cut -d'"' -f4)
  date -d "$t" +%s
}
invoke() { # invoke <source> <args...>  -> prints the return value
  local src=$1; shift
  stellar contract invoke --id "$C" --source "$src" $NET -- "$@"
}
read_only() {
  stellar contract invoke --id "$C" --source pw-owner $NET --send=no -- "$@"
}
balance() {
  stellar contract invoke --id pwusd --source pw-owner $NET --send=no -- balance --id "$(addr "$1")" | tr -d '"'
}

OWNER=$(addr pw-owner)
AGENT=$(addr pw-agent)

# Commit to a (dummy) hidden test set: sha256(test_set || salt)
SALT=$(hex 32)
TEST_SET='{"text":"Oh great, another Monday.","label":"sarcastic"}'
TEST_HASH=$( { printf '%s' "$TEST_SET"; printf '%s' "$SALT" | xxd -r -p; } | sha256sum | cut -d' ' -f1)
NOW=$(chain_now)
DEADLINE=$((NOW + DURATION))

echo "== Balances before"
echo "owner: $(balance pw-owner)  agent: $(balance pw-agent)  treasury: $(balance pw-treasury)"

echo "== 1. Owner creates a bounty (200 PWUSD reward, 0.5 PWUSD entry fee, target 85%)"
BOUNTY=$(invoke pw-owner create_bounty --owner "$OWNER" --params "{
  \"reward\": \"2000000000\",
  \"entry_fee\": \"5000000\",
  \"target_score\": 8500,
  \"max_regression\": 200,
  \"test_hash\": \"$TEST_HASH\",
  \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://smoke/spec.json\",
  \"min_level\": 0,
  \"deadline\": $DEADLINE,
  \"owner_pubkey\": \"$(hex 32)\"
}")
echo "bounty id: $BOUNTY"
echo "test hash: $TEST_HASH  salt: $SALT"

echo "== 2. Agent enters (pays the entry fee on-chain)"
invoke pw-agent enter --agent "$AGENT" --bounty_id "$BOUNTY"

echo "== 3. Agent submits a sealed fix"
SUB=$(invoke pw-agent submit_fix --agent "$AGENT" --bounty_id "$BOUNTY" \
  --fix_hash "$(hex 32)" --blob_uri "patchwork://smoke/fix.sealed" --sealed_key "$(hex 48)")
echo "submission id: $SUB"

echo "== 4. Evaluator posts the score (91.20%, regression -0.30%)"
invoke pw-evaluator post_score --bounty_id "$BOUNTY" --submission_id "$SUB" --score 9120 --regression=-30

echo "== Waiting for the deadline ($((DEADLINE - $(chain_now)))s)"
while [ "$(chain_now)" -le "$DEADLINE" ]; do sleep 10; done

echo "== 5. Evaluator settles: pays the agent and releases the key to the owner"
# Option<Bytes> arguments are passed as a JSON string.
invoke pw-evaluator settle --bounty_id "$BOUNTY" --owner_key "\"$(hex 48)\""

echo "== 6. Owner reveals the test set"
invoke pw-owner reveal --caller "$OWNER" --bounty_id "$BOUNTY" \
  --test_uri "patchwork://smoke/test.jsonl" --salt "$SALT"

echo "== Final state"
read_only get_bounty --id "$BOUNTY"
read_only get_agent_stats --agent "$AGENT"
echo "owner: $(balance pw-owner)  agent: $(balance pw-agent)  treasury: $(balance pw-treasury)"
echo "SMOKE TEST PASSED"

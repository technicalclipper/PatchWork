#!/usr/bin/env bash
# Pays a bounty's entry fee over x402 on testnet, through a running API.
#
#   1. owner creates a bounty with a 0.5 PWUSD entry fee
#   2. agent calls POST /bounties/:id/enter, gets 402, signs the payment,
#      and the API settles it and calls register_entry as the evaluator
#   3. checks: the entry is on-chain, the treasury got the fee, and the API
#      recorded the payment and shows the entry as paid over x402
#   4. after the deadline the evaluator settles (no fixes), refunding the owner
#
# Needs the API running (npm run api) with EVALUATOR_SECRET set, a computer
# clock in sync with the network, and the CLI identities pw-owner, pw-agent,
# pw-evaluator and pw-treasury.
set -euo pipefail
cd "$(dirname "$0")/../.."

API=${API_URL:-http://localhost:8787}
NET="--network testnet"
C="patchwork-bounty"
DURATION=${DURATION:-360}
FEE=5000000

addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
invoke() { local src=$1; shift; stellar contract invoke --id "$C" --source "$src" $NET -- "$@"; }
balance() { stellar contract invoke --id pwusd --source pw-owner $NET --send=no -- balance --id "$(addr "$1")" | tr -d '"'; }
ledger_time() { curl -sf "$API/health" | grep -o '"ledgerTime":[0-9]*' | cut -d: -f2; }

wait_for() {
  local url=$1 pattern=$2 limit=${3:-60} waited=0
  until curl -sf "$url" | grep -Eq "$pattern"; do
    if (( waited >= limit )); then echo "FAIL: $url did not match /$pattern/ in ${limit}s" >&2; exit 1; fi
    sleep 2; waited=$((waited + 2))
  done
  echo "   ok after ${waited}s"
}

curl -sf "$API/config" | grep -q '"enabled":true' || { echo "API at $API is not running or paid entry is off" >&2; exit 1; }
drift=$(( $(date +%s) - $(ledger_time) ))
if (( drift < -60 || drift > 60 )); then
  echo "WARNING: local clock is ${drift}s off the network; x402 settlement will likely be rejected (sync the clock)" >&2
fi

echo "== 1. Owner creates a bounty with a 0.5 PWUSD entry fee"
BOUNTY=$(invoke pw-owner create_bounty --owner "$(addr pw-owner)" --params "{
  \"reward\": \"100000000\", \"entry_fee\": \"$FEE\", \"target_score\": 8000, \"max_regression\": 200,
  \"test_hash\": \"$(hex 32)\", \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://demo/bounty/spec.json\", \"min_level\": 0,
  \"deadline\": $(( $(ledger_time) + DURATION )), \"owner_pubkey\": \"$(hex 32)\"
}")
echo "   bounty #$BOUNTY"
TREASURY_BEFORE=$(balance pw-treasury)

cleanup() {
  echo "== 4. Waiting for the deadline, then the evaluator settles (owner refunded)"
  wait_for "$API/bounties/$BOUNTY" "\"status\":\"scoring\"" $((DURATION + 60))
  invoke pw-evaluator settle --bounty_id "$BOUNTY" > /dev/null 2>&1
  wait_for "$API/bounties/$BOUNTY" "\"status\":\"refunded\""
}
trap cleanup EXIT

echo "== 2. Agent pays the entry fee over x402"
node services/api/src/cli.ts enter "$BOUNTY" --as pw-agent | tee .data/x402-enter.json
grep -q '"status": 200' .data/x402-enter.json

echo "== 3. Checks"
check() { if "$@"; then :; else echo "FAIL: $*" >&2; exit 1; fi; }
ENTRY=$(stellar contract invoke --id "$C" --source pw-owner $NET --send=no -- get_entry --bounty_id "$BOUNTY" --agent "$(addr pw-agent)")
check test "$ENTRY" = "0"
echo "   entry is on-chain (get_entry = $ENTRY)"
TREASURY_AFTER=$(balance pw-treasury)
check test $(( TREASURY_AFTER - TREASURY_BEFORE )) -eq "$FEE"
echo "   treasury received $FEE units"
wait_for "$API/bounties/$BOUNTY" "\"paidOnChain\":false"
curl -sf "$API/payments?agent=$(addr pw-agent)" | grep -q "\"bountyId\":$BOUNTY" || { echo "FAIL: payment not recorded" >&2; exit 1; }
echo "   payment recorded by the API"

echo "X402 CHECK PASSED (bounty #$BOUNTY)"

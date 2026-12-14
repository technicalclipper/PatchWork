#!/usr/bin/env bash
# Checks that a running API (npm run api) follows the contract live on testnet.
#
#   1. owner creates a small bounty      -> API lists it as open
#   2. agent enters                      -> API shows the entry and its tx
#   3. deadline passes                   -> API reports it as scoring
#   4. evaluator settles with no fixes   -> API shows it refunded
#
# Needs the Stellar CLI identities pw-owner, pw-agent and pw-evaluator.
# Usage: demo/scripts/testnet-indexer-check.sh   (API_URL defaults to http://localhost:8787)
set -euo pipefail
cd "$(dirname "$0")/../.."

API=${API_URL:-http://localhost:8787}
NET="--network testnet"
C="patchwork-bounty"
DURATION=${DURATION:-360}

addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
invoke() { local src=$1; shift; stellar contract invoke --id "$C" --source "$src" $NET -- "$@"; }
chain_now() { curl -sf "$API/health" | grep -o '"ledgerTime":[0-9]*' | cut -d: -f2; }

# Polls GET $1 until its body matches the regex $2 (up to $3 seconds).
wait_for() {
  local url=$1 pattern=$2 limit=${3:-60} waited=0
  until curl -sf "$url" | grep -Eq "$pattern"; do
    if (( waited >= limit )); then echo "FAIL: $url did not match /$pattern/ in ${limit}s" >&2; exit 1; fi
    sleep 2; waited=$((waited + 2))
  done
  echo "   ok after ${waited}s"
}

curl -sf "$API/health" > /dev/null || { echo "API is not running at $API (start it with: npm run api)" >&2; exit 1; }

echo "== 1. Owner creates a 10 PWUSD bounty that ends in ${DURATION}s"
DEADLINE=$(( $(chain_now) + DURATION ))
BOUNTY=$(invoke pw-owner create_bounty --owner "$(addr pw-owner)" --params "{
  \"reward\": \"100000000\",
  \"entry_fee\": \"0\",
  \"target_score\": 8000,
  \"max_regression\": 200,
  \"test_hash\": \"$(hex 32)\",
  \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://demo/bounty/spec.json\",
  \"min_level\": 0,
  \"deadline\": $DEADLINE,
  \"owner_pubkey\": \"$(hex 32)\"
}")
echo "   bounty #$BOUNTY"
wait_for "$API/bounties?status=open" "\"id\":$BOUNTY,\"title\":\"Teach it"

echo "== 2. Agent enters"
invoke pw-agent enter --agent "$(addr pw-agent)" --bounty_id "$BOUNTY" > /dev/null
wait_for "$API/bounties/$BOUNTY" "\"entryCount\":1.*\"entries\":\\[\\{\"bountyId\":$BOUNTY"

echo "== 3. Waiting for the deadline"
wait_for "$API/bounties/$BOUNTY" "\"status\":\"scoring\"" $((DURATION + 60))

echo "== 4. Evaluator settles: no fixes, so the owner is refunded"
invoke pw-evaluator settle --bounty_id "$BOUNTY" > /dev/null
wait_for "$API/bounties/$BOUNTY" "\"status\":\"refunded\""

echo
curl -sf "$API/bounties/$BOUNTY" | grep -o '"type":"[a-z_]*","bountyId":[0-9]*' | sed 's/^/   event /'
echo "INDEXER CHECK PASSED (bounty #$BOUNTY)"

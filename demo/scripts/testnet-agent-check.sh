#!/usr/bin/env bash
# Runs the agent loop on one fresh testnet bounty, end to end up to "fix ready".
#
#   1. owner creates a bounty for the demo task with a 0.5 PWUSD entry fee
#   2. `patchwork-agent plan` shows the agent's decision (pays nothing)
#   3. `patchwork-agent run --bounty N`: the agent pays the fee over x402
#      (Python client), downloads the public data, trains a LoRA fix and
#      self-checks it against the on-chain target
#   4. checks: entry on-chain, fix ready in the agent's state
#   5. after the deadline the evaluator settles (no fix submitted yet: sealing
#      and submission are step 11), refunding the owner
#
# Needs the API running with EVALUATOR_SECRET and the demo data seeded
# (npm run -w services/api seed-demo), a CUDA GPU, a synced clock and the CLI
# identities pw-owner, pw-agent and pw-evaluator.
set -euo pipefail
cd "$(dirname "$0")/../.."

API=${API_URL:-http://localhost:8787}
NET="--network testnet"
C="patchwork-bounty"
DURATION=${DURATION:-600}
FEE=5000000
AGENT_BIN=${AGENT_BIN:-.venv/Scripts/patchwork-agent}
export AGENT_SECRET=${AGENT_SECRET:-pw-agent} PYTHONIOENCODING=utf-8

addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
invoke() { local src=$1; shift; stellar contract invoke --id "$C" --source "$src" $NET -- "$@"; }
ledger_time() { curl -sf "$API/health" | grep -o '"ledgerTime":[0-9]*' | cut -d: -f2; }
check() { if "$@"; then :; else echo "FAIL: $*" >&2; exit 1; fi; }
# Contract reads, retried: the public testnet RPC sometimes answers 5xx.
read_contract() {
  local out
  for attempt in 1 2 3 4; do
    if out=$(stellar contract invoke --id "$C" --source pw-owner $NET --send=no -- "$@" 2>/dev/null); then echo "$out"; return 0; fi
    sleep $((attempt * 3))
  done
  echo "FAIL: contract read $1 kept failing" >&2; return 1
}

wait_for() {
  local url=$1 pattern=$2 limit=${3:-60} waited=0
  until curl -sf "$url" | grep -Eq "$pattern"; do
    if (( waited >= limit )); then echo "FAIL: $url did not match /$pattern/ in ${limit}s" >&2; exit 1; fi
    sleep 5; waited=$((waited + 5))
  done
  echo "   ok after ${waited}s"
}

curl -sf "$API/config" | grep -q '"enabled":true' || { echo "API at $API is not running or paid entry is off" >&2; exit 1; }
curl -sf -o /dev/null "$API/files/demo/bounty/train_pool.jsonl" || { echo "demo data not seeded: npm run -w services/api seed-demo" >&2; exit 1; }

echo "== 1. Owner creates a bounty with a 0.5 PWUSD entry fee"
BOUNTY=$(invoke pw-owner create_bounty --owner "$(addr pw-owner)" --params "{
  \"reward\": \"100000000\", \"entry_fee\": \"$FEE\", \"target_score\": 8000, \"max_regression\": 200,
  \"test_hash\": \"$(hex 32)\", \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://demo/bounty/spec.json\", \"min_level\": 0,
  \"deadline\": $(( $(ledger_time) + DURATION )), \"owner_pubkey\": \"$(hex 32)\"
}")
echo "   bounty #$BOUNTY"

cleanup() {
  echo "== 5. Waiting for the deadline, then the evaluator settles (owner refunded)"
  wait_for "$API/bounties/$BOUNTY" "\"status\":\"scoring\"" $((DURATION + 60))
  invoke pw-evaluator settle --bounty_id "$BOUNTY" > /dev/null 2>&1
  wait_for "$API/bounties/$BOUNTY" "\"status\":\"refunded\""
}
trap cleanup EXIT
wait_for "$API/bounties?status=open" "\"id\":$BOUNTY"

echo "== 2. The agent's plan (pays nothing)"
"$AGENT_BIN" plan

echo "== 3. The agent takes the bounty"
"$AGENT_BIN" run --bounty "$BOUNTY" | tee .data/agent-check.json

echo "== 4. Checks"
ENTRY=$(read_contract get_entry --bounty_id "$BOUNTY" --agent "$(addr pw-agent)")
check test "$ENTRY" = "0"
echo "   entry is on-chain"
check grep -q '"status": "ready"' .data/agent-check.json
echo "   fix ready: $(grep -o '"estimate_bps": [0-9]*' .data/agent-check.json)"
curl -sf "$API/payments?agent=$(addr pw-agent)" | grep -q "\"bountyId\":$BOUNTY" || { echo "FAIL: payment not recorded" >&2; exit 1; }
echo "   x402 payment recorded by the API"

echo "AGENT CHECK PASSED (bounty #$BOUNTY)"

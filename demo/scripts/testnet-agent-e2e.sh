#!/usr/bin/env bash
# The whole Patchwork flow on testnet, with every party running for real:
#
#   owner      commits to the hidden test set and creates a bounty (100 PWUSD,
#              0.5 entry fee, target 80%)
#   evaluator  registers it and runs its loop: score fixes, settle, reveal
#   web        a viewer watches the agent's live console over the API
#   agent      decides, pays the entry fee over x402, trains a LoRA fix,
#              self-checks it, seals it to the evaluator, uploads it and calls
#              submit_fix, then follows it until the bounty settles
#   owner      opens the winning fix with their own key; anyone checks the
#              revealed test set against the on-chain hash
#
# Needs the API running with EVALUATOR_SECRET (npm run api) and the demo data
# seeded, .env with EVALUATOR_X25519_SECRET, a CUDA GPU, a synced clock and
# the CLI identities from AGENTS.md. About 12 minutes.
set -euo pipefail
cd "$(dirname "$0")/../.."

API=${API_URL:-http://localhost:8787}
NET="--network testnet"
C="patchwork-bounty"
DURATION=${DURATION:-600}
REWARD=1000000000  # 100 PWUSD
FEE=5000000        # 0.5 PWUSD
WORK=.data/agent-e2e
HIDDEN=demo/bounty/hidden/test.jsonl
if [ -d .venv/Scripts ]; then BIN=.venv/Scripts; else BIN=.venv/bin; fi
export AGENT_SECRET=${AGENT_SECRET:-pw-agent} AGENT_WORK_DIR=$WORK/agent PYTHONIOENCODING=utf-8
export HF_HOME=${HF_HOME:-$PWD/.data/hf} HF_HUB_DISABLE_SYMLINKS_WARNING=1

addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
invoke() { local src=$1; shift; stellar contract invoke --id "$C" --source "$src" $NET -- "$@"; }
ledger_time() { curl -sf "$API/health" | grep -o '"ledgerTime":[0-9]*' | cut -d: -f2; }
json_field() { "$BIN/python" -c "import json,sys; print(json.load(sys.stdin)[sys.argv[1]])" "$1"; }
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
balance() {
  local out
  for attempt in 1 2 3 4; do
    if out=$(stellar contract invoke --id pwusd --source pw-owner $NET --send=no -- balance --id "$(addr "$1")" 2>/dev/null); then
      echo "$out" | tr -d '"'; return 0
    fi
    sleep $((attempt * 3))
  done
  return 1
}

curl -sf "$API/config" | grep -q '"enabled":true' || { echo "API at $API is not running or paid entry is off" >&2; exit 1; }
curl -sf -o /dev/null "$API/files/demo/bounty/train_pool.jsonl" || { echo "demo data not seeded: npm run -w services/api seed-demo" >&2; exit 1; }
rm -rf "$WORK" && mkdir -p "$WORK"
AGENT_BEFORE=$(balance pw-agent)

echo "== 1. Owner commits to the hidden test set and creates the bounty"
SALT=$(hex 32)
TEST_HASH=$( { cat "$HIDDEN"; printf '%s' "$SALT" | xxd -r -p; } | sha256sum | cut -d' ' -f1)
"$BIN/patchwork-seal" keygen --out "$WORK/owner.key" > "$WORK/owner.json"
BOUNTY=$(invoke pw-owner create_bounty --owner "$(addr pw-owner)" --params "{
  \"reward\": \"$REWARD\", \"entry_fee\": \"$FEE\", \"target_score\": 8000, \"max_regression\": 200,
  \"test_hash\": \"$TEST_HASH\", \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://demo/bounty/spec.json\", \"min_level\": 0,
  \"deadline\": $(( $(ledger_time) + DURATION )), \"owner_pubkey\": \"$(json_field public_key < "$WORK/owner.json")\"
}")
echo "   bounty #$BOUNTY"

echo "== 2. Evaluator registers it and starts its loop"
"$BIN/patchwork-evaluator" register "$BOUNTY" --spec demo/bounty/spec.json --hidden "$HIDDEN" --salt "$SALT" \
  --test-uri "https://github.com/technicalclipper/PatchWork/blob/main/$HIDDEN"
"$BIN/patchwork-evaluator" run --interval 10 > "$WORK/evaluator.log" 2>&1 &
EVAL_PID=$!

echo "== 3. A web viewer watches the agent's live console"
"$BIN/python" - "$API" "$(addr pw-agent)" "$WORK/viewer.jsonl" > /dev/null 2>&1 <<'EOF' &
import json, sys
from websockets.sync.client import connect
api, agent, out = sys.argv[1:4]
with connect(api.replace("http", "ws", 1) + f"/live/{agent}") as ws, open(out, "a", encoding="utf-8") as f:
    for message in ws:
        data = json.loads(message)
        if data.get("type") == "event":
            f.write(json.dumps(data["event"]) + "\n"); f.flush()
EOF
VIEWER_PID=$!
cleanup() { kill "$EVAL_PID" "$VIEWER_PID" 2>/dev/null || true; }
trap cleanup EXIT

echo "== 4. The agent takes the bounty and follows it to the end"
"$BIN/patchwork-agent" run --bounty "$BOUNTY" --wait | tee "$WORK/agent-result.json"
check grep -q '"status": "won"' "$WORK/agent-result.json"
echo "   the agent won bounty #$BOUNTY"

echo "== 5. Evaluator reveals the test set (waiting for its loop)"
until read_contract get_reveal --bounty_id "$BOUNTY" | grep -q salt; do sleep 10; done

echo "== 6. Checks"
FIX_HASH=$(grep -o '"fix_hash": "[0-9a-f]*"' "$WORK/agent-result.json" | head -1 | cut -d'"' -f4)
read_contract get_bounty --id "$BOUNTY" > "$WORK/bounty.json"
OWNER_KEY=$(json_field owner_key < "$WORK/bounty.json")
"$BIN/patchwork-seal" open --blob ".data/storage/fixes/$(sha256sum "$WORK"/agent/runs/*/fix.sealed | cut -d' ' -f1).sealed" \
  --sealed-key "$OWNER_KEY" --secret-file "$WORK/owner.key" --hash "$FIX_HASH" --out "$WORK/owner-fix" > /dev/null
echo "   the owner opened the winning fix with their own key; it matches fix hash ${FIX_HASH:0:12}…"
REVEALED_SALT=$(read_contract get_reveal --bounty_id "$BOUNTY" | json_field salt)
CHECK=$( { cat "$HIDDEN"; printf '%s' "$REVEALED_SALT" | xxd -r -p; } | sha256sum | cut -d' ' -f1)
check test "$CHECK" = "$TEST_HASH"
echo "   sha256(revealed test set || salt) matches the on-chain test hash"
AGENT_AFTER=$(balance pw-agent)
check test $(( AGENT_AFTER - AGENT_BEFORE )) -eq $(( REWARD - FEE ))
echo "   agent balance: +$(( (AGENT_AFTER - AGENT_BEFORE) / 10000000 )).$(( (AGENT_AFTER - AGENT_BEFORE) % 10000000 / 100000 )) PWUSD (reward minus entry fee)"
check test "$(grep -c '"type": "train"' "$WORK/viewer.jsonl")" -gt 0
check grep -q '"set": "hidden"' "$WORK/viewer.jsonl"
echo "   the web viewer saw $(wc -l < "$WORK/viewer.jsonl") live events, training and the hidden score included"

echo "AGENT E2E PASSED (bounty #$BOUNTY)"

#!/usr/bin/env bash
# One real bounty on testnet with the real evaluator:
#
#   owner     commits to the demo hidden test set and creates a bounty
#   evaluator registers it (checks the test set against the on-chain hash)
#   agent     enters, seals an adapter to the evaluator and submits it
#   evaluator opens, scores (GPU) and posts the score on-chain
#   evaluator after the deadline: settles, re-sealing the fix key to the owner
#   evaluator reveals the test set and salt
#   owner     opens the winning fix with their own key and checks its hash
#
# The adapter is the untrained one from make_test_adapter.py, which scores
# exactly the baseline (50%), so this bounty's target is set to 40% to let it
# win. Trained fixes come with the agent in step 10.
#
# Needs: the Stellar CLI identities and aliases from AGENTS.md, .env with
# EVALUATOR_X25519_SECRET, and `uv sync --all-packages`.
#
# Usage: bash demo/scripts/testnet-e2e.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

NET="--network testnet"
C="patchwork-bounty"
DURATION=${DURATION:-420}
WORK=.data/e2e
STORAGE=.data/storage
if [ -d .venv/Scripts ]; then BIN=.venv/Scripts; else BIN=.venv/bin; fi
EVAL="$BIN/patchwork-evaluator"
SEAL="$BIN/patchwork-seal"
PY="$BIN/python"
export HF_HOME=${HF_HOME:-$PWD/.data/hf} HF_HUB_DISABLE_SYMLINKS_WARNING=1 PYTHONIOENCODING=utf-8

addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
chain_now() {
  local t
  t=$(curl -s "https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1" \
    | grep -o '"closed_at": *"[^"]*"' | head -1 | cut -d'"' -f4)
  date -d "$t" +%s
}
invoke() { local src=$1; shift; stellar contract invoke --id "$C" --source "$src" $NET -- "$@"; }
read_only() { stellar contract invoke --id "$C" --source pw-owner $NET --send=no -- "$@"; }
balance() {
  stellar contract invoke --id pwusd --source pw-owner $NET --send=no -- balance --id "$(addr "$1")" | tr -d '"'
}
json_field() { "$PY" -c "import json,sys; print(json.load(sys.stdin)[sys.argv[1]])" "$1"; }

OWNER=$(addr pw-owner)
AGENT=$(addr pw-agent)
HIDDEN=demo/bounty/hidden/test.jsonl
rm -rf "$WORK" && mkdir -p "$WORK" "$STORAGE/fixes"

echo "== Balances before"
echo "owner: $(balance pw-owner)  agent: $(balance pw-agent)  treasury: $(balance pw-treasury)"

echo "== 1. Owner commits to the hidden test set and creates the bounty"
SALT=$(hex 32)
TEST_HASH=$( { cat "$HIDDEN"; printf '%s' "$SALT" | xxd -r -p; } | sha256sum | cut -d' ' -f1)
"$SEAL" keygen --out "$WORK/owner.key" > "$WORK/owner.json"
OWNER_PUB=$(json_field public_key < "$WORK/owner.json")
DEADLINE=$(( $(chain_now) + DURATION ))
BOUNTY=$(invoke pw-owner create_bounty --owner "$OWNER" --params "{
  \"reward\": \"1000000000\",
  \"entry_fee\": \"5000000\",
  \"target_score\": 4000,
  \"max_regression\": 200,
  \"test_hash\": \"$TEST_HASH\",
  \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://demo/bounty/spec.json\",
  \"min_level\": 0,
  \"deadline\": $DEADLINE,
  \"owner_pubkey\": \"$OWNER_PUB\"
}")
echo "bounty #$BOUNTY  reward 100 PWUSD  target 40.00%  test hash $TEST_HASH"

echo "== 2. Evaluator registers the bounty (hidden test checked against the chain)"
"$EVAL" register "$BOUNTY" --spec demo/bounty/spec.json --hidden "$HIDDEN" --salt "$SALT" \
  --test-uri "https://github.com/technicalclipper/PatchWork/blob/main/$HIDDEN"

echo "== 3. Agent enters and submits a sealed fix"
invoke pw-agent enter --agent "$AGENT" --bounty_id "$BOUNTY" > /dev/null
[ -d .data/test-adapter ] || "$PY" demo/scripts/make_test_adapter.py --out .data/test-adapter
"$SEAL" seal --adapter .data/test-adapter --to "$("$EVAL" pubkey)" --out "$WORK/fix" > /dev/null
FIX_HASH=$(json_field fix_hash < "$WORK/fix/fix.json")
SEALED_KEY=$(json_field sealed_key < "$WORK/fix/fix.json")
cp "$WORK/fix/fix.sealed" "$STORAGE/fixes/$FIX_HASH.sealed"
SUB=$(invoke pw-agent submit_fix --agent "$AGENT" --bounty_id "$BOUNTY" --fix_hash "$FIX_HASH" \
  --blob_uri "patchwork://fixes/$FIX_HASH.sealed" --sealed_key "$SEALED_KEY")
echo "submission #$SUB  fix hash $FIX_HASH"

echo "== 4. Evaluator opens, scores and posts the score"
"$EVAL" score "$BOUNTY"

echo "== Waiting for the deadline ($((DEADLINE - $(chain_now)))s)"
while [ "$(chain_now)" -lt "$DEADLINE" ]; do sleep 10; done
sleep 10

echo "== 5. Evaluator settles: pays the winner, re-seals the fix key to the owner"
"$EVAL" settle "$BOUNTY"

echo "== 6. Evaluator reveals the test set and salt"
"$EVAL" reveal "$BOUNTY"

echo "== 7. Owner opens the winning fix with their own key"
read_only get_bounty --id "$BOUNTY" > "$WORK/bounty.json"
OWNER_KEY=$(json_field owner_key < "$WORK/bounty.json")
"$SEAL" open --blob "$STORAGE/fixes/$FIX_HASH.sealed" --sealed-key "$OWNER_KEY" \
  --secret-file "$WORK/owner.key" --hash "$FIX_HASH" --out "$WORK/owner-fix"

echo "== 8. Anyone can check the commitment from the reveal"
read_only get_reveal --bounty_id "$BOUNTY" > "$WORK/reveal.json"
REVEALED_SALT=$(json_field salt < "$WORK/reveal.json")
CHECK=$( { cat "$HIDDEN"; printf '%s' "$REVEALED_SALT" | xxd -r -p; } | sha256sum | cut -d' ' -f1)
[ "$CHECK" = "$TEST_HASH" ] && echo "sha256(test set || revealed salt) matches the on-chain test hash"

echo "== Final state"
"$EVAL" status "$BOUNTY"
echo "owner: $(balance pw-owner)  agent: $(balance pw-agent)  treasury: $(balance pw-treasury)"
echo "E2E TEST PASSED (bounty #$BOUNTY)"

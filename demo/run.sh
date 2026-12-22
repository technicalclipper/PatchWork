#!/usr/bin/env bash
# One-command Patchwork demo on Stellar testnet. No GPU needed.
#
#   npm run demo            (or: bash demo/run.sh)
#
# It sets up a private copy of Patchwork on testnet, then runs one bounty from
# start to finish with every party for real:
#
#   setup      fresh accounts funded by friendbot, a test dollar token (PWUSD),
#              the bounty contract deployed from deployments/patchwork_bounty.wasm,
#              and the API on http://localhost:8797
#   owner      commits to a hidden test set and locks 100 PWUSD in a bounty
#   evaluator  registers it, then scores fixes, settles and reveals on-chain
#   agent      pays the 0.5 PWUSD entry fee over x402, self-checks the
#              pre-trained LoRA adapter in demo/adapters/sarcasm-lora, seals
#              it to the evaluator and submits it, then follows it to the end
#   anyone     audits the finished bounty from public data only
#
# Then the API stays up so you can open the bounty in the web app (Ctrl+C
# stops it; DEMO_EXIT=1 exits right away).
#
# Training is swapped for the pre-trained adapter so the run fits on a laptop
# CPU; everything else (x402, sealing, scoring, settlement, the reveal) is the
# real code. Live GPU training: `patchwork-agent run` (see AGENTS.md).
#
# Takes about 30 minutes on a laptop CPU, most of it model scoring and the
# wait for the bounty deadline (20 minutes, so a slow laptop still submits in
# time). Needs
# the Stellar CLI, Node 24+, uv and internet access. Re-runs reuse the
# accounts and the deployment in .data/demo; DEMO_FRESH=1 starts over.
set -euo pipefail
cd "$(dirname "$0")/.."

P=${DEMO_PREFIX:-pwdemo}
DIR=.data/demo
PORT=${DEMO_API_PORT:-8797}
API=http://localhost:$PORT
DURATION=${DEMO_MINUTES:-20}
REWARD=1000000000 # 100 PWUSD (7 decimals)
FEE=5000000       # 0.5 PWUSD
HIDDEN=demo/bounty/hidden/test.jsonl
NET="--network testnet"
export STELLAR_NETWORK=testnet PYTHONIOENCODING=utf-8 HF_HUB_DISABLE_SYMLINKS_WARNING=1 TRANSFORMERS_VERBOSITY=error
export HF_HOME=${HF_HOME:-$PWD/.data/hf}

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
note() { printf '   %s\n' "$*"; }
die() { printf '\033[31mDEMO FAILED: %s\033[0m\n' "$*" >&2; exit 1; }
need() { command -v "$1" > /dev/null 2>&1 || die "$1 is not installed ($2)"; }
addr() { stellar keys address "$1"; }
hex() { od -An -tx1 -N"$1" /dev/urandom | tr -d ' \n'; }
HORIZON=${STELLAR_HORIZON_URL:-https://horizon-testnet.stellar.org}
exists() { curl -sf -o /dev/null "$HORIZON/accounts/$1"; }
fund() { # friendbot, then wait until the account shows up
  local a
  a=$(addr "$1")
  exists "$a" && return 0
  for attempt in 1 2 3 4 5; do
    curl -sf -o /dev/null "https://friendbot.stellar.org/?addr=$a" || stellar keys fund "$1" $NET > /dev/null 2>&1 || true
    for _ in 1 2 3 4 5; do exists "$a" && return 0; sleep 2; done
    sleep $((attempt * 5))
  done
  die "friendbot could not fund $1 ($a); try again in a few minutes"
}
retry() { # the public testnet RPC sometimes answers 5xx or "queue full"
  local out
  for attempt in 1 2 3 4 5; do
    if out=$("$@" 2>&1); then printf '%s\n' "$out"; return 0; fi
    sleep $((attempt * 4))
  done
  printf '%s\n' "$out" >&2; return 1
}

say "Checking tools"
need stellar "https://developers.stellar.org/docs/tools/cli/install-cli"
need node "Node.js 24 or newer"
need uv "https://docs.astral.sh/uv/"
need curl "curl"
if [ -d .venv/Scripts ]; then BIN=$PWD/.venv/Scripts; else BIN=$PWD/.venv/bin; fi
[ -x "$BIN/patchwork-agent" ] || [ -x "$BIN/patchwork-agent.exe" ] || { note "installing Python packages (uv sync, a few minutes the first time)"; uv sync --all-packages; }
[ -d node_modules ] || { note "installing Node packages"; npm install --no-audit --no-fund; }
[ "${DEMO_FRESH:-}" = 1 ] && rm -rf "$DIR"
mkdir -p "$DIR"
STATE=$DIR/state.env

if [ ! -f "$STATE" ]; then
  say "Setting up a private copy of Patchwork on testnet (once, about 2 minutes)"
  for who in issuer owner agent evaluator treasury; do
    id=$P-$who
    stellar keys address "$id" > /dev/null 2>&1 || stellar keys generate "$id" > /dev/null
    fund "$id"
    note "$who  $(addr "$id")"
  done
  ISSUER=$(addr $P-issuer)
  TOKEN=$(retry stellar contract asset deploy --asset "PWUSD:$ISSUER" --source $P-issuer $NET | tail -1) \
    || TOKEN=$(stellar contract id asset --asset "PWUSD:$ISSUER" $NET)
  note "PWUSD token  $TOKEN"
  for who in owner agent treasury; do
    retry stellar tx new change-trust --source $P-$who --line "PWUSD:$ISSUER" $NET > /dev/null
  done
  retry stellar contract invoke --id "$TOKEN" --source $P-issuer $NET -- mint --to "$(addr $P-owner)" --amount 10000000000 > /dev/null
  retry stellar contract invoke --id "$TOKEN" --source $P-issuer $NET -- mint --to "$(addr $P-agent)" --amount 100000000 > /dev/null
  note "minted 1,000 PWUSD to the owner and 10 PWUSD to the agent"
  CONTRACT=$(retry stellar contract deploy --wasm deployments/patchwork_bounty.wasm --source $P-treasury $NET -- \
    --admin "$(addr $P-treasury)" --evaluator "$(addr $P-evaluator)" \
    --treasury "$(addr $P-treasury)" --token "$TOKEN" | tail -1)
  note "bounty contract  $CONTRACT"
  "$BIN/patchwork-seal" keygen --out "$DIR/evaluator-x25519.key" > "$DIR/evaluator-x25519.json"
  cat > "$STATE" <<EOF
TOKEN=$TOKEN
CONTRACT=$CONTRACT
ISSUER=$ISSUER
EVALUATOR_X25519_PUBLIC=$(grep -o '"public_key": "[0-9a-f]*"' "$DIR/evaluator-x25519.json" | cut -d'"' -f4)
UPLOAD_SECRET=$(hex 32)
EOF
fi
# shellcheck disable=SC1090
source "$STATE"

# Everything below talks to the private copy; these override .env.
export BOUNTY_CONTRACT_ID=$CONTRACT USDC_CONTRACT_ID=$TOKEN
export EVALUATOR_SECRET=$P-evaluator EVALUATOR_ADDRESS=$(addr $P-evaluator) TREASURY_ADDRESS=$(addr $P-treasury)
export EVALUATOR_X25519_SECRET=$(tr -d '\r\n' < "$DIR/evaluator-x25519.key") EVALUATOR_X25519_PUBLIC
export FAUCET_SECRET=$P-issuer FAUCET_ASSET="PWUSD:$ISSUER"
export API_URL=$API API_PORT=$PORT API_UPLOAD_SECRET=$UPLOAD_SECRET
export DATABASE_URL=./$DIR/api.sqlite STORAGE_DIR=./$DIR/storage EVALUATOR_WORK_DIR=./$DIR/evaluator
export AGENT_SECRET=$P-agent AGENT_WORK_DIR=./$DIR/agent AGENT_STRATEGIES=./demo/strategies AGENT_RULES=
WORK=$DIR/run-$(date +%Y%m%d-%H%M%S)
mkdir -p "$WORK"

say "Starting the API on $API"
node services/api/src/cli.ts seed-demo > "$WORK/seed.log" 2>&1 || die "seeding the demo files failed, see $WORK/seed.log"
node services/api/src/cli.ts serve > "$WORK/api.log" 2>&1 &
PIDS=($!)
cleanup() { kill "${PIDS[@]}" 2> /dev/null || true; }
trap cleanup EXIT
for _ in $(seq 60); do curl -sf "$API/health" > /dev/null 2>&1 && break; sleep 1; done
curl -sf "$API/health" > /dev/null || die "the API did not start, see $WORK/api.log"
LEDGER_TIME=$(curl -sf "$API/health" | grep -o '"ledgerTime":[0-9]*' | cut -d: -f2)

say "1. Owner commits to the hidden test set and locks 100 PWUSD"
SALT=$(hex 32)
TEST_HASH=$( { cat "$HIDDEN"; printf '%s' "$SALT" | xxd -r -p; } | sha256sum | cut -d' ' -f1)
"$BIN/patchwork-seal" keygen --out "$WORK/owner.key" > "$WORK/owner.json"
OWNER_PUB=$(grep -o '"public_key": "[0-9a-f]*"' "$WORK/owner.json" | cut -d'"' -f4)
BOUNTY=$(retry stellar contract invoke --id "$CONTRACT" --source $P-owner $NET -- create_bounty --owner "$(addr $P-owner)" --params "{
  \"reward\": \"$REWARD\", \"entry_fee\": \"$FEE\", \"target_score\": 8000, \"max_regression\": 200,
  \"test_hash\": \"$TEST_HASH\", \"model_uri\": \"hf://Qwen/Qwen2.5-0.5B-Instruct\",
  \"spec_uri\": \"patchwork://demo/bounty/spec.json\", \"min_level\": 0,
  \"deadline\": $((LEDGER_TIME + DURATION * 60)), \"owner_pubkey\": \"$OWNER_PUB\"
}" | tail -1 | tr -d '"')
note "bounty #$BOUNTY: Qwen2.5-0.5B calls 50% of sarcastic headlines right; reach 80% on the hidden test"
note "without losing more than 2 points of general knowledge. Deadline in $DURATION minutes."
note "test set hash (on-chain): ${TEST_HASH:0:16}…  the test set itself stays with the evaluator"

say "2. Evaluator registers the bounty and starts its loop"
"$BIN/patchwork-evaluator" register "$BOUNTY" --spec demo/bounty/spec.json --hidden "$HIDDEN" --salt "$SALT" \
  --test-uri "https://github.com/technicalclipper/PatchWork/blob/main/$HIDDEN" > "$WORK/register.log" 2>&1 \
  || die "evaluator register failed, see $WORK/register.log"
"$BIN/patchwork-evaluator" run --interval 10 > "$WORK/evaluator.log" 2>&1 &
PIDS+=($!)
note "scoring the base model on the hidden and general-knowledge sets in the background"

say "3. Agent enters over x402, checks the fix, seals and submits it (5 to 10 minutes on a CPU)"
note "follow it live: $WORK/agent.log"
"$BIN/patchwork-agent" run --bounty "$BOUNTY" --wait > "$WORK/agent.log" 2>&1 \
  || { tail -20 "$WORK/agent.log" >&2; die "the agent did not finish, see $WORK/agent.log"; }
grep -q '"status": "won"' "$WORK/agent.log" || { tail -30 "$WORK/agent.log" >&2; die "the agent did not win"; }
grep -E ' (eval|chain) ' "$WORK/agent.log" | sed 's/^/   /' || true
note "the agent won bounty #$BOUNTY"

say "4. Evaluator reveals the test set"
for _ in $(seq 60); do
  retry stellar contract invoke --id "$CONTRACT" --source $P-owner $NET --send=no -- get_reveal --bounty_id "$BOUNTY" 2> /dev/null | grep -q salt && break
  sleep 10
done

say "5. Anyone can audit it: chain, published files and a re-score of the winning fix"
"$BIN/patchwork-evaluator" audit "$BOUNTY" --owner-key "$WORK/owner.key" --api "$API" --contract "$CONTRACT" 2>&1 \
  | grep --line-buffered -v -e "HTTP Request" -e "Loading weights" | tee "$WORK/audit.txt" || true
grep -q "All checks passed" "$WORK/audit.txt" || die "the audit did not pass"
kill "${PIDS[1]}" 2> /dev/null || true # the evaluator loop

cat <<EOF

DEMO PASSED: bounty #$BOUNTY settled on testnet and checked from public data.

  Contract   https://stellar.expert/explorer/testnet/contract/$CONTRACT
  Owner      https://stellar.expert/explorer/testnet/account/$(addr $P-owner)
  Agent      https://stellar.expert/explorer/testnet/account/$(addr $P-agent)
  Logs       $WORK

To see it in the web app, leave this running and in another terminal:
  API_URL=$API NEXT_PUBLIC_API_URL=$API npm run web
then open http://localhost:3000/bounties/$BOUNTY and http://localhost:3000/verify/$BOUNTY

This demo's API keeps running on $API until you press Ctrl+C.
EOF
if [ "${DEMO_EXIT:-}" != 1 ]; then wait "${PIDS[0]}"; fi

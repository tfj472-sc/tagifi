#!/usr/bin/env bash
# Boots a throwaway local validator (with coolerpact deployed) and the verifier in mock mode,
# runs scripts/e2e-local.ts, then stops both by PID and deletes the ledger.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
SO="$ROOT/anchor/target/deploy/coolerpact.so"
PROGRAM_ID="$(node -e 'console.log(require(process.argv[1]).address)' "$ROOT/app/src/program/idl/coolerpact.json")"
RPC_PORT="${E2E_RPC_PORT:-8899}"
VERIFIER_PORT="${E2E_VERIFIER_PORT:-8791}"
LEDGER="$(mktemp -d "${TMPDIR:-/tmp}/coolerpact-e2e-ledger.XXXXXX")"
[ -f "$SO" ] || { echo "missing $SO - run 'pnpm anchor:build' first"; exit 1; }

VAL_PID=""; VER_PID=""
cleanup() {
  [ -n "$VER_PID" ] && kill "$VER_PID" 2>/dev/null
  [ -n "$VAL_PID" ] && kill "$VAL_PID" 2>/dev/null
  sleep 1
  rm -rf "$LEDGER"
}
trap cleanup EXIT

solana-test-validator --reset --quiet --ledger "$LEDGER" --rpc-port "$RPC_PORT" \
  --bpf-program "$PROGRAM_ID" "$SO" >"$LEDGER.validator.log" 2>&1 &
VAL_PID=$!
VERIFIER_MODE=mock AUDITOR_DEMO=1 VERIFIER_PORT="$VERIFIER_PORT" pnpm --silent --filter verifier start >"$LEDGER.verifier.log" 2>&1 &
VER_PID=$!

for i in $(seq 1 90); do
  curl -sf "http://127.0.0.1:$RPC_PORT" -X POST -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' | grep -q ok && break
  sleep 1
done
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$VERIFIER_PORT/health" >/dev/null && break; sleep 1; done

cd "$ROOT/verifier" && RPC_URL="http://127.0.0.1:$RPC_PORT" VERIFIER_URL="http://127.0.0.1:$VERIFIER_PORT" \
  pnpm exec tsx ../scripts/e2e-local.ts
RC=$?
rm -f "$LEDGER.validator.log" "$LEDGER.verifier.log"
exit $RC

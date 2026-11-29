#!/usr/bin/env bash
# Long-running LOCAL copy of the deployed system for security testing: a test validator (non-default ports, so
# `pnpm anchor:test` and `pnpm e2e:local` can still run beside it), the API dev server (port 8792, simulator on,
# mock M-Pesa) and the Vite dev server (port 5199, localnet RPC). Writes $SANDBOX_DIR/sandbox.json and pids.
# Stop it with: kill $(cat "$SANDBOX_DIR/pids")
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
SANDBOX_DIR="${SANDBOX_DIR:?set SANDBOX_DIR to an empty scratch directory}"
RPC_PORT="${SANDBOX_RPC_PORT:-8999}"
API_PORT=8792 # the Vite proxy targets 8792
APP_PORT=5199
SO="$ROOT/anchor/target/deploy/halisi.so"
PROGRAM_ID="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).address)' "$ROOT/app/src/program/idl/halisi.json")"
mkdir -p "$SANDBOX_DIR"
ADMIN_KEY="$SANDBOX_DIR/admin.json"
solana-keygen new --no-bip39-passphrase --silent --force -o "$ADMIN_KEY" >/dev/null

solana-test-validator --reset --quiet --limit-ledger-size 5000 --ticks-per-slot "${SANDBOX_TICKS_PER_SLOT:-480}" --ledger "${SANDBOX_LEDGER:-$SANDBOX_DIR/ledger}" \
  --rpc-port "$RPC_PORT" --faucet-port 9911 --gossip-port 8011 --dynamic-port-range 8300-8400 \
  --upgradeable-program "$PROGRAM_ID" "$SO" "$ADMIN_KEY" >"$SANDBOX_DIR/validator.log" 2>&1 &
echo $! >"$SANDBOX_DIR/pids"

(cd "$ROOT/app" && PORT="$API_PORT" SOLANA_RPC_URL="http://127.0.0.1:$RPC_PORT" HALISI_ENABLE_SIM=1 \
  HALISI_APP_URL="http://localhost:$APP_PORT" exec pnpm exec tsx server/dev.ts) >"$SANDBOX_DIR/api.log" 2>&1 &
echo $! >>"$SANDBOX_DIR/pids"

for i in $(seq 1 90); do
  curl -sf "http://127.0.0.1:$RPC_PORT" -X POST -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' | grep -q ok && break
  sleep 1
done
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$API_PORT/api/health" >/dev/null && break; sleep 1; done

(cd "$ROOT/app" && RPC_URL="http://127.0.0.1:$RPC_PORT" API_URL="http://127.0.0.1:$API_PORT" APP_URL="http://localhost:$APP_PORT" \
  ADMIN_KEYPAIR="$ADMIN_KEY" SANDBOX_DIR="$SANDBOX_DIR" pnpm exec tsx ../scripts/sandbox-setup.ts) || { echo "sandbox setup failed"; exit 1; }

(cd "$ROOT/app" && VITE_SOLANA_CLUSTER=localnet VITE_RPC_URL="http://127.0.0.1:$RPC_PORT" \
  exec pnpm exec vite --port "$APP_PORT" --strictPort) >"$SANDBOX_DIR/app.log" 2>&1 &
echo $! >>"$SANDBOX_DIR/pids"
for i in $(seq 1 30); do curl -sf "http://localhost:$APP_PORT/" >/dev/null && break; sleep 1; done
echo "sandbox ready: $(cat "$SANDBOX_DIR/sandbox.json" | head -c 400)"
wait

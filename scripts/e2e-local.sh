#!/usr/bin/env bash
# Boots a throwaway local validator (halisi deployed as an upgradeable program whose upgrade
# authority is a throwaway admin key) and the API dev server (virtual chips; payments wallet to wallet
# in USDC, or mock M-Pesa with E2E_PAYMENTS_MPESA=1), runs scripts/e2e-local.ts, then stops both by
# PID and deletes the ledger and the admin key.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
SO="$ROOT/anchor/target/deploy/halisi.so"
PROGRAM_ID="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).address)' "$ROOT/app/src/program/idl/halisi.json")"
RPC_PORT="${E2E_RPC_PORT:-8899}"
API_PORT="${E2E_API_PORT:-8792}"
# The validator's default gossip port is 8000, which any other running test validator (the sandbox
# included) already holds, so use the same off-default ports as anchor/Anchor.toml [test.validator].
GOSSIP_PORT="${E2E_GOSSIP_PORT:-8410}"
DYNAMIC_PORTS="${E2E_DYNAMIC_PORT_RANGE:-8420-8520}"
LEDGER="$(mktemp -d "${TMPDIR:-/tmp}/halisi-e2e-ledger.XXXXXX")"
[ -f "$SO" ] || { echo "missing $SO - run 'pnpm anchor:build' first"; rm -rf "$LEDGER"; exit 1; }

ADMIN_KEY="$LEDGER.admin.json"
# A throwaway ES256 key standing in for Privy: the API verifies the e2e's access tokens with its public half
# (PRIVY_VERIFICATION_KEY), so the account and order steps run without a Privy app.
PRIVY_KEY="$LEDGER.privy.pem"
PRIVY_APP="e2e-tagifi"
VAL_PID=""; API_PID=""
cleanup() {
  [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null
  [ -n "$VAL_PID" ] && kill "$VAL_PID" 2>/dev/null
  wait $API_PID $VAL_PID 2>/dev/null
  sleep 1
  rm -rf "$LEDGER" "$LEDGER.validator.log" "$LEDGER.api.log" "$ADMIN_KEY" "$PRIVY_KEY"
}
trap cleanup EXIT

# init_config must be signed by the program's upgrade authority
solana-keygen new --no-bip39-passphrase --silent --force -o "$ADMIN_KEY" >/dev/null
solana-test-validator --reset --quiet --ledger "$LEDGER" --rpc-port "$RPC_PORT" \
  --gossip-port "$GOSSIP_PORT" --dynamic-port-range "$DYNAMIC_PORTS" \
  --upgradeable-program "$PROGRAM_ID" "$SO" "$ADMIN_KEY" >"$LEDGER.validator.log" 2>&1 &
VAL_PID=$!

PRIVY_PUB="$(node -e '
const c = require("crypto"), fs = require("fs");
const { privateKey, publicKey } = c.generateKeyPairSync("ec", { namedCurve: "P-256" });
fs.writeFileSync(process.argv[1], privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
process.stdout.write(publicKey.export({ type: "spki", format: "pem" }));' "$PRIVY_KEY")"

# PAYMENTS_MPESA: off by default (wallet-to-wallet USDC only); E2E_PAYMENTS_MPESA=1 runs the mock M-Pesa sale instead
(cd "$ROOT/app" && PORT="$API_PORT" SOLANA_RPC_URL="http://127.0.0.1:$RPC_PORT" HALISI_ENABLE_SIM=1 PAYMENTS_MPESA="${E2E_PAYMENTS_MPESA:-0}" \
  HALISI_APP_URL="http://localhost:5199" PRIVY_APP_ID="$PRIVY_APP" PRIVY_VERIFICATION_KEY="$PRIVY_PUB" \
  DELIVERY_PROVIDER=mock MESSAGING_PROVIDER=mock KYB_PROVIDER=mock PAYOUT_PROVIDER=mock ORDER_SYNC_SECS=0 \
  exec pnpm exec tsx server/dev.ts) >"$LEDGER.api.log" 2>&1 &
API_PID=$!

ok=0
for i in $(seq 1 90); do
  curl -sf "http://127.0.0.1:$RPC_PORT" -X POST -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' | grep -q ok && { ok=1; break; }
  sleep 1
done
[ "$ok" = 1 ] || { echo "validator did not start"; tail -20 "$LEDGER.validator.log"; grep -E "panicked|error" "$LEDGER/validator.log" 2>/dev/null | tail -5; exit 1; }
ok=0
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$API_PORT/api/health" >/dev/null && { ok=1; break; }; sleep 1; done
[ "$ok" = 1 ] || { echo "API did not start"; tail -20 "$LEDGER.api.log"; exit 1; }

cd "$ROOT/app" && RPC_URL="http://127.0.0.1:$RPC_PORT" API_URL="http://127.0.0.1:$API_PORT" ADMIN_KEYPAIR="$ADMIN_KEY" \
  E2E_PRIVY_KEY="$PRIVY_KEY" E2E_PRIVY_APP_ID="$PRIVY_APP" \
  pnpm exec tsx ../scripts/e2e-local.ts
RC=$?
[ "$RC" = 0 ] || { echo "--- api log tail"; tail -15 "$LEDGER.api.log"; }
exit $RC

# Ephemeral Yaci devnet runner for `just test-frontend-e2e`.
# Drives `frontend/src/api/live.ts` against a real throwaway devnet using a
# throwaway mnemonic wallet, then tears down the devnet on exit.
set -eu

if [ -n "${INDEXER_URL:-}" ]; then
  exec npm run test:e2e
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=devnet/scripts/devnet-lib.sh
. "$REPO_ROOT/devnet/scripts/devnet-lib.sh"

require_yaci_devkit

API_URL="http://localhost:8080/api/v1/"
LOG="/tmp/vigil-frontend-e2e-devnet.log"

teardown() {
  status=${1:-$?}
  trap '' INT TERM
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    echo "Recent devnet log (keys redacted):"
    print_redacted_log "$LOG" 40
  fi
  echo "Tearing down the ephemeral devnet ..."
  stop_devnet
  rm -f "$LOG"
  exit "$status"
}
trap teardown EXIT
trap 'teardown 130' INT
trap 'teardown 143' TERM

echo "Starting ephemeral Yaci devnet for frontend live-mode E2E ..."
start_devnet 60 "$LOG"

echo "Waiting for the devnet node, indexer and faucet (up to 150s) ..."
wait_devnet_ready "$API_URL" 60 || { echo "✗ Devnet did not become ready."; exit 1; }

INDEXER_URL="$API_URL" YACI_ADMIN_URL="http://localhost:10000" npm run test:e2e

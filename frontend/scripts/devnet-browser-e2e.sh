# Real Chromium browser E2E test against an ephemeral local devnet stack
# (60s epochs, --block-time 2 -> f=0.5, k=5, 4 real producing pools, 28 simulated pools, devnet service, Vite).
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
FRONTEND_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$FRONTEND_DIR/.." && pwd)"
# shellcheck source=devnet/scripts/devnet-lib.sh
. "$REPO_ROOT/devnet/scripts/devnet-lib.sh"

require_yaci_devkit

EPOCH_LENGTH="${DEVNET_EPOCH_LENGTH:-60}"
BLOCK_TIME="${DEVNET_BLOCK_TIME:-2}"
SVC_PORT="${DEVNET_SERVICE_PORT:-8787}"
FRONTEND_PORT="${FRONTEND_PORT:-5188}"
RUN_DIR="$REPO_ROOT/devnet/.run"
YACI_LOG="$RUN_DIR/yaci-devnet.log"
SVC_LOG="$RUN_DIR/devnet-service.log"
VITE_LOG="$RUN_DIR/vite.log"

check_ports_free 8080 10000 3001 3011 3012 3013 3014 "$SVC_PORT" "$FRONTEND_PORT"

SVC_PID=""
VITE_PID=""
ENV_PUBLISHED=0

teardown() {
  status=${1:-$?}
  trap '' INT TERM
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    if [ -f "$SVC_LOG" ]; then
      echo "Recent devnet-service log:" >&2
      tail -n 40 "$SVC_LOG" >&2 || true
    fi
    if [ -f "$VITE_LOG" ]; then
      echo "Recent Vite log:" >&2
      tail -n 30 "$VITE_LOG" >&2 || true
    fi
    if [ -f "$YACI_LOG" ]; then
      echo "Recent devnet log (keys redacted):" >&2
      print_redacted_log "$YACI_LOG" 40 >&2
    fi
  fi
  stop_devnet_stack "$REPO_ROOT" "$RUN_DIR"
  exit "$status"
}
trap teardown EXIT
trap 'teardown 130' INT
trap 'teardown 143' TERM

start_devnet_stack "$REPO_ROOT" "$RUN_DIR" "$EPOCH_LENGTH" "$BLOCK_TIME" \
  "$SVC_PORT" "$FRONTEND_PORT" 127.0.0.1 "$YACI_LOG" "$VITE_LOG" "$SVC_LOG"

cd "$FRONTEND_DIR"
VIGIL_E2E_URL="http://127.0.0.1:${FRONTEND_PORT}" \
VIGIL_INDEXER_URL="http://127.0.0.1:8080/api/v1" \
VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${SVC_PORT}" \
  npx playwright test "$@"

# Run the full local Vigil stack:
#   1. Local Yaci DevKit devnet (60-second epochs, --block-time 2 -> f=0.5, k=5) + root .env connection details
#   2. 4 real block-producing pools (NORTH 1%, TIDE 3%, REEF 8%, GULL 20%)
#   3. 28 registered simulated pools + Settings (groups: core=16, solo=8, green=8)
#   4. Devnet service (pool simulator HTTP API + operator rebalance loop)
#   5. Vigil web app (Vite dev server)
#
# Ctrl-C (or any failure) tears down every process, removes devnet/.run/, and
# clears the root .env connection details so `git status` stays clean.
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=devnet/scripts/devnet-lib.sh
. "$SCRIPT_DIR/devnet-lib.sh"

require_yaci_devkit

EPOCH_LENGTH="${DEVNET_EPOCH_LENGTH:-60}"
BLOCK_TIME="${DEVNET_BLOCK_TIME:-2}"
SVC_PORT="${DEVNET_SERVICE_PORT:-8787}"
FRONTEND_PORT="${FRONTEND_PORT:-5173}"
FRONTEND_HOST="${FRONTEND_HOST:-127.0.0.1}"
RUN_DIR="$REPO_ROOT/devnet/.run"
YACI_LOG="$RUN_DIR/yaci-devnet.log"
VITE_LOG="$RUN_DIR/vite.log"

check_ports_free 8080 10000 3001 3011 3012 3013 3014 "$SVC_PORT" "$FRONTEND_PORT"

SVC_PID=""
VITE_PID=""
ENV_PUBLISHED=0

teardown() {
  status=${1:-$?}
  trap '' INT TERM
  trap - EXIT
  if [ "$status" -ne 0 ] && [ "$status" -ne 130 ] && [ "$status" -ne 143 ]; then
    if [ -f "$VITE_LOG" ]; then
      echo "Recent web app log:" >&2
      tail -n 30 "$VITE_LOG" >&2 || true
    fi
    if [ -f "$YACI_LOG" ]; then
      echo "Recent devnet log (keys redacted):" >&2
      print_redacted_log "$YACI_LOG" 40 >&2
    fi
  fi
  echo ""
  echo "Stopping Vigil local devnet stack ..."
  stop_devnet_stack "$REPO_ROOT" "$RUN_DIR"
  exit "$status"
}
trap teardown EXIT
trap 'teardown 130' INT
trap 'teardown 143' TERM

# Ensure frontend dependencies exist from a fresh clone.
just -f "$REPO_ROOT/frontend/Justfile" install >/dev/null

start_devnet_stack "$REPO_ROOT" "$RUN_DIR" "$EPOCH_LENGTH" "$BLOCK_TIME" \
  "$SVC_PORT" "$FRONTEND_PORT" "$FRONTEND_HOST" "$YACI_LOG" "$VITE_LOG"

echo ""
if [ "$FRONTEND_HOST" = "0.0.0.0" ] || [ "$FRONTEND_HOST" = "::" ]; then
  echo "Vigil is running on http://localhost:${FRONTEND_PORT} (listening on all interfaces, ${FRONTEND_HOST}:${FRONTEND_PORT})"
elif [ "$FRONTEND_HOST" = "127.0.0.1" ] || [ "$FRONTEND_HOST" = "localhost" ]; then
  echo "Vigil is running at http://localhost:${FRONTEND_PORT}"
else
  echo "Vigil is running at http://${FRONTEND_HOST}:${FRONTEND_PORT}"
fi
echo "Press Ctrl-C to stop the web app, devnet service, and devnet."

# Keep running until Ctrl-C or until either background process exits.
while kill -0 "$SVC_PID" 2>/dev/null && kill -0 "$VITE_PID" 2>/dev/null; do
  sleep 2
done
echo "✗ A local service exited unexpectedly." >&2
exit 1

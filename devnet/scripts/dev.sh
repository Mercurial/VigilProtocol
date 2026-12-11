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
API_URL="http://localhost:8080/api/v1/"
ADMIN_URL="http://localhost:10000"
RUN_DIR="$REPO_ROOT/devnet/.run"
YACI_LOG="$RUN_DIR/yaci-devnet.log"
VITE_LOG="$RUN_DIR/vite.log"

check_ports_free 8080 10000 3001 3011 3012 3013 3014 "$SVC_PORT" "$FRONTEND_PORT"

SVC_PID=""
VITE_PID=""
ENV_PUBLISHED=0

teardown() {
  status=${1:-$?}
  trap - EXIT INT TERM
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
  stop_process_group "$VITE_PID"
  stop_process_group "$SVC_PID"
  sh "$SCRIPT_DIR/start-producers.sh" --stop "$RUN_DIR" 2>/dev/null || true
  stop_devnet
  rm -rf "$RUN_DIR"
  if [ "$ENV_PUBLISHED" -eq 1 ]; then
    node "$SCRIPT_DIR/set-env.mjs" --clear >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap teardown EXIT
trap 'teardown 130' INT
trap 'teardown 143' TERM

mkdir -p "$RUN_DIR"

# Ensure frontend dependencies exist from a fresh clone.
just -f "$REPO_ROOT/frontend/Justfile" install >/dev/null

echo "Starting local Yaci devnet (${EPOCH_LENGTH}s epochs, block-time ${BLOCK_TIME}s) ..."
start_devnet "$EPOCH_LENGTH" "$YACI_LOG" "$BLOCK_TIME"

echo "Waiting for the devnet node, indexer and faucet (up to 150s) ..."
wait_devnet_ready "$API_URL" "$EPOCH_LENGTH" || { echo "✗ Devnet did not become ready." >&2; exit 1; }

node "$SCRIPT_DIR/set-env.mjs" >/dev/null
ENV_PUBLISHED=1

echo "Starting 4 block-producing stake pools (NORTH, TIDE, REEF, GULL) ..."
sh "$SCRIPT_DIR/start-producers.sh" "$RUN_DIR"

INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
  node "$REPO_ROOT/off-chain/dist/cli.js" devnet-setup --out-dir "$RUN_DIR"

echo "Verifying all 4 producing pools are on one chain with node-1 ..."
INDEXER_URL="$API_URL" sh "$SCRIPT_DIR/start-producers.sh" --verify-chain "$RUN_DIR"

if command -v setsid >/dev/null 2>&1; then
  INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
    setsid node "$REPO_ROOT/off-chain/dist/cli.js" devnet-service \
      --dir "$RUN_DIR" --port "$SVC_PORT" --interval 15 < /dev/null &
else
  set -m 2>/dev/null
  INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
    node "$REPO_ROOT/off-chain/dist/cli.js" devnet-service \
      --dir "$RUN_DIR" --port "$SVC_PORT" --interval 15 < /dev/null &
  set +m
fi
SVC_PID=$!

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${SVC_PORT}/health" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$SVC_PID" 2>/dev/null; then
    echo "✗ Devnet service exited unexpectedly." >&2
    exit 1
  fi
  sleep 1
done

if ! curl -sf "http://127.0.0.1:${SVC_PORT}/health" >/dev/null 2>&1; then
  echo "✗ Devnet service did not become ready on port ${SVC_PORT}." >&2
  exit 1
fi

if command -v setsid >/dev/null 2>&1; then
  (
    cd "$REPO_ROOT/frontend"
    exec setsid env VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${SVC_PORT}" \
      ./node_modules/.bin/vite --host "$FRONTEND_HOST" --port "$FRONTEND_PORT" --strictPort
  ) >"$VITE_LOG" 2>&1 < /dev/null &
else
  set -m 2>/dev/null
  (
    cd "$REPO_ROOT/frontend"
    exec env VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${SVC_PORT}" \
      ./node_modules/.bin/vite --host "$FRONTEND_HOST" --port "$FRONTEND_PORT" --strictPort
  ) >"$VITE_LOG" 2>&1 < /dev/null &
  set +m
fi
VITE_PID=$!

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null 2>&1; then
    break
  fi
  if ! kill -0 "$VITE_PID" 2>/dev/null; then
    echo "✗ Web app dev server exited unexpectedly." >&2
    exit 1
  fi
  sleep 1
done

if ! curl -sf "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null 2>&1; then
  echo "✗ Web app dev server did not become ready on port ${FRONTEND_PORT}." >&2
  exit 1
fi

echo ""
echo "Vigil is running at http://localhost:${FRONTEND_PORT}"
echo "Press Ctrl-C to stop the web app, devnet service, and devnet."

# Keep running until Ctrl-C or until either background process exits.
while kill -0 "$SVC_PID" 2>/dev/null && kill -0 "$VITE_PID" 2>/dev/null; do
  sleep 2
done
echo "✗ A local service exited unexpectedly." >&2
exit 1

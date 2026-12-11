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
API_URL="http://localhost:8080/api/v1/"
ADMIN_URL="http://localhost:10000"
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
  trap - EXIT INT TERM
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
    if command -v docker >/dev/null 2>&1 && [ "$(docker inspect -f '{{.State.Running}}' yaci-devnet 2>/dev/null || true)" = "true" ]; then
      echo "Recent yaci-store sync/reconnect log:" >&2
      docker exec yaci-devnet sh -c 'grep -iE "disconnect|closed|reconnect|connected|refused|reset|error|rollback|Block No:" /app/store/logs/yaci-store.log 2>/dev/null | tail -n 20' >&2 2>/dev/null || true
      echo "Recent node-1 Mempool/P2P log:" >&2
      docker exec yaci-devnet sh -c 'grep -iE "Mempool|Rejected|PeerSelection" /tmp/vigil-bp/node-1.log 2>/dev/null | tail -n 20' >&2 2>/dev/null || true
      echo "Recent bp-1 Mempool log:" >&2
      docker exec yaci-devnet sh -c 'grep -iE "Mempool|Rejected" /tmp/vigil-bp/bp-1/node.log 2>/dev/null | tail -n 10' >&2 2>/dev/null || true
    fi
  fi
  stop_process_group "$VITE_PID"
  stop_process_group "$SVC_PID"
  sh "$REPO_ROOT/devnet/scripts/start-producers.sh" --stop "$RUN_DIR" 2>/dev/null || true
  stop_devnet
  rm -rf "$RUN_DIR"
  if [ "$ENV_PUBLISHED" -eq 1 ]; then
    node "$REPO_ROOT/devnet/scripts/set-env.mjs" --clear >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap teardown EXIT
trap 'teardown 130' INT
trap 'teardown 143' TERM

mkdir -p "$RUN_DIR"

echo "Starting local Yaci devnet (${EPOCH_LENGTH}s epochs, block-time ${BLOCK_TIME}s) ..."
start_devnet "$EPOCH_LENGTH" "$YACI_LOG" "$BLOCK_TIME"
wait_devnet_ready "$API_URL" "$EPOCH_LENGTH" || { echo "✗ Devnet did not become ready." >&2; exit 1; }

node "$REPO_ROOT/devnet/scripts/set-env.mjs" >/dev/null
ENV_PUBLISHED=1

echo "Starting 4 block-producing stake pools ..."
sh "$REPO_ROOT/devnet/scripts/start-producers.sh" "$RUN_DIR"

INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
  node "$REPO_ROOT/off-chain/dist/cli.js" devnet-setup --out-dir "$RUN_DIR"

echo "Verifying all 4 producing pools are on one chain with node-1 ..."
INDEXER_URL="$API_URL" sh "$REPO_ROOT/devnet/scripts/start-producers.sh" --verify-chain "$RUN_DIR"

if command -v setsid >/dev/null 2>&1; then
  INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
    setsid node "$REPO_ROOT/off-chain/dist/cli.js" devnet-service \
      --dir "$RUN_DIR" --port "$SVC_PORT" --interval 15 >"$SVC_LOG" 2>&1 < /dev/null &
else
  set -m 2>/dev/null
  INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
    node "$REPO_ROOT/off-chain/dist/cli.js" devnet-service \
      --dir "$RUN_DIR" --port "$SVC_PORT" --interval 15 >"$SVC_LOG" 2>&1 < /dev/null &
  set +m
fi
SVC_PID=$!

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${SVC_PORT}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -sf "http://127.0.0.1:${SVC_PORT}/health" >/dev/null 2>&1 || { echo "✗ Devnet service did not become ready." >&2; exit 1; }

if command -v setsid >/dev/null 2>&1; then
  (
    cd "$FRONTEND_DIR"
    exec setsid env VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${SVC_PORT}" \
      ./node_modules/.bin/vite --host 127.0.0.1 --port "$FRONTEND_PORT" --strictPort
  ) >"$VITE_LOG" 2>&1 < /dev/null &
else
  set -m 2>/dev/null
  (
    cd "$FRONTEND_DIR"
    exec env VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${SVC_PORT}" \
      ./node_modules/.bin/vite --host 127.0.0.1 --port "$FRONTEND_PORT" --strictPort
  ) >"$VITE_LOG" 2>&1 < /dev/null &
  set +m
fi
VITE_PID=$!

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -sf "http://127.0.0.1:${FRONTEND_PORT}/" >/dev/null 2>&1 || { echo "✗ Web app dev server did not become ready." >&2; exit 1; }

cd "$FRONTEND_DIR"
VIGIL_E2E_URL="http://127.0.0.1:${FRONTEND_PORT}" \
VIGIL_INDEXER_URL="http://127.0.0.1:8080/api/v1" \
VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${SVC_PORT}" \
  npx playwright test "$@"

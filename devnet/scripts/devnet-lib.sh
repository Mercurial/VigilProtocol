# Shared Yaci DevKit lifecycle helpers sourced by devnet/scripts/devnet-test.sh,
# frontend/scripts/devnet-e2e.sh, and devnet/scripts/dev.sh.
# POSIX sh compatible (macOS and Linux).

YACI_PIDFILE="${YACI_PIDFILE:-$HOME/.yaci-cli/yaci-cli.pid}"
DEVNET_PID="${DEVNET_PID:-}"

require_yaci_devkit() {
  if ! command -v yaci-devkit >/dev/null 2>&1; then
    echo "✗ yaci-devkit is not installed." >&2
    echo "  Install it: npm install -g @bloxbean/yaci-devkit" >&2
    return 1
  fi
}

check_ports_free() {
  node -e '
const net = require("node:net");
const ports = process.argv.slice(1).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const probe = (port, host) => new Promise((resolve) => {
  const srv = net.createServer();
  srv.unref();
  srv.once("error", (err) => {
    if (err && (err.code === "EADDRINUSE" || err.code === "EACCES")) resolve(false);
    else resolve(true);
  });
  srv.once("listening", () => srv.close(() => resolve(true)));
  srv.listen(port, host);
});
(async () => {
  const busy = [];
  for (const p of ports) {
    const okLoop = await probe(p, "127.0.0.1");
    const okAny = okLoop ? await probe(p, "0.0.0.0") : false;
    if (!okLoop || !okAny) busy.push(p);
  }
  if (busy.length > 0) {
    console.error("✗ Cannot start because port(s) are already in use: " + busy.join(", ") + ". Stop what is using them and try again.");
    process.exit(1);
  }
})();
' "$@"
}

# Is any of these PIDs (or `-PGID` process groups) still alive?
any_alive() {
  for p in "$@"; do
    kill -0 "$p" 2>/dev/null && return 0
  done
  return 1
}

# The process tree under a PID, as it is right now.
process_tree() {
  ps -A -o pid= -o ppid= | awk -v root="$1" '
    { parent[$1] = $2 }
    END {
      keep[root] = 1
      do { n = 0; for (p in parent) if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; n++ } } while (n)
      for (p in keep) print p
    }'
}

# Stop a child process started in its own process group (or fall back to its process tree).
stop_process_group() {
  pid="$1"
  [ -n "$pid" ] || return 0
  if kill -0 "-$pid" 2>/dev/null; then
    set -- "-$pid"
  else
    # shellcheck disable=SC2046
    set -- $(process_tree "$pid")
  fi
  [ "$#" -gt 0 ] || return 0
  kill -TERM "$@" 2>/dev/null || true
  waited=0
  while any_alive "$@" && [ "$waited" -lt 10 ]; do
    sleep 1
    waited=$((waited + 1))
  done
  kill -KILL "$@" 2>/dev/null || true
}

# Start Yaci DevKit in its own process group so stop_devnet stops every component.
# Optional 3rd argument sets --block-time (e.g. 2 gives activeSlotsCoeff=0.5 for multi-producer devnets).
start_devnet() {
  epoch_length="${1:-60}"
  log_file="$2"
  block_time="${3:-}"
  if [ -n "$block_time" ]; then
    set -- yaci-devkit up --enable-yaci-store --epoch-length "$epoch_length" --block-time "$block_time"
  else
    set -- yaci-devkit up --enable-yaci-store --epoch-length "$epoch_length"
  fi
  if command -v setsid >/dev/null 2>&1; then
    nohup setsid "$@" >"$log_file" 2>&1 < /dev/null &
  else
    set -m 2>/dev/null
    nohup "$@" >"$log_file" 2>&1 < /dev/null &
    set +m
  fi
  DEVNET_PID=$!
}

# Print the tail of a Yaci log with any seed/key lines stripped.
print_redacted_log() {
  log_file="$1"
  lines="${2:-60}"
  grep -Ev 'Key|Mnemonic|Seed|ed25519' "$log_file" 2>/dev/null | tail -n "$lines" || true
}

# Stop the whole devnet (wrapper, yaci-cli, cardano-node, ogmios, yaci-store) and
# wait until its HTTP ports stop answering before returning.
# Upstream: https://github.com/bloxbean/yaci-devkit/issues/220
stop_devnet() {
  [ -n "$DEVNET_PID" ] || return 0
  if kill -0 "-$DEVNET_PID" 2>/dev/null; then
    set -- "-$DEVNET_PID"
  else
    cli_pid=""
    if [ -f "$YACI_PIDFILE" ]; then
      cli_pid="$(cat "$YACI_PIDFILE" 2>/dev/null || true)"
      ps -p "$cli_pid" -o comm= 2>/dev/null | grep -q yaci-cli || cli_pid=""
    fi
    # shellcheck disable=SC2046
    set -- $(process_tree "$DEVNET_PID") ${cli_pid:+$(process_tree "$cli_pid")}
  fi
  if [ "$#" -gt 0 ]; then
    kill -TERM "$@" 2>/dev/null || true
    waited=0
    while any_alive "$@" && [ "$waited" -lt 15 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    kill -KILL "$@" 2>/dev/null || true
  fi
  # Remove stale PID file so the next yaci-devkit run cannot kill a reused PID.
  if [ -f "$YACI_PIDFILE" ] && ! kill -0 "$(cat "$YACI_PIDFILE" 2>/dev/null || echo 0)" 2>/dev/null; then
    rm -f "$YACI_PIDFILE"
  fi
  # Wait for Yaci Store and admin ports to close so the next devnet run sees a clean slate.
  waited=0
  while [ "$waited" -lt 15 ]; do
    if ! curl -sf http://127.0.0.1:8080/api/v1/blocks/latest >/dev/null 2>&1 && \
       ! curl -sf http://127.0.0.1:10000/local-cluster/api/admin/devnet >/dev/null 2>&1; then
      break
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

# Wait until the devnet node is forging live blocks, Yaci Store is caught up,
# and a 2 ADA faucet top-up to an unspendable zero-hash probe address succeeds.
wait_devnet_ready() {
  api_url="${1:-http://localhost:8080/api/v1/}"
  expected_epoch_len="${2:-}"
  node -e '
const apiUrl = process.argv[1];
const expectedEpoch = process.argv[2] ? Number(process.argv[2]) : null;
const url = `${apiUrl}blocks/latest`;
const infoUrl = "http://localhost:10000/local-cluster/api/admin/devnet";
const adminUrl = "http://localhost:10000/local-cluster/api/admin/devnet/tip";
const faucetUrl = "http://localhost:10000/local-cluster/api/addresses/topup";
const probeAddress = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
const deadline = Date.now() + 150000;
let firstHeight;
let chainReady = false;
let lastFaucet = "no response";
const probe = async () => {
  try {
    if (!chainReady) {
      const [res, admin, infoRes] = await Promise.all([
        fetch(url, { signal: AbortSignal.timeout(5000) }),
        fetch(adminUrl, { signal: AbortSignal.timeout(5000) }),
        expectedEpoch ? fetch(infoUrl, { signal: AbortSignal.timeout(5000) }) : Promise.resolve(null),
      ]);
      const epochOk = !infoRes || (infoRes.ok && Number((await infoRes.json()).epochLength) === expectedEpoch);
      if (res.ok && admin.ok && epochOk) {
        const block = await res.json();
        const { tips } = await admin.json();
        const tip = tips?.find((value) => value.nodeName === "node-1");
        if (Number.isInteger(tip?.blockNumber) && tip.blockNumber >= 0 &&
            Number.isInteger(block.height) && block.height >= 0) {
          firstHeight ??= tip.blockNumber;
          chainReady = tip.blockNumber > firstHeight && block.height >= firstHeight;
        }
      }
    }
    if (chainReady) {
      const res = await fetch(faucetUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: probeAddress, adaAmount: 2 }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) process.exit(0);
      lastFaucet = "HTTP " + res.status + " " + (await res.text());
    }
  } catch (err) {
    if (chainReady) lastFaucet = String(err);
  }
  if (Date.now() > deadline) {
    console.error(chainReady
      ? "timed out waiting for the devnet faucet (last response: " + lastFaucet + ")"
      : "timed out waiting for the devnet node and indexer");
    process.exit(1);
  }
  setTimeout(probe, 3000);
};
probe();
' "$api_url" "$expected_epoch_len"
}

# Wait until an HTTP endpoint answers 2xx while the owning PID stays alive.
wait_http_ready() {
  url="$1"
  pid="$2"
  label="$3"
  timeout_sec="${4:-30}"
  for _ in $(seq 1 "$timeout_sec"); do
    if curl -sf "$url" >/dev/null 2>&1; then
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "✗ ${label} exited unexpectedly." >&2
      return 1
    fi
    sleep 1
  done
  echo "✗ ${label} did not become ready at ${url}." >&2
  return 1
}

# Start the full local Vigil devnet stack (Yaci devnet, 4 real producers, 28 simulated
# pools + Settings, one-chain verification, devnet-service, Vite web app).
# Sets SVC_PID, VITE_PID, and ENV_PUBLISHED in the caller's shell for stop_devnet_stack.
start_devnet_stack() {
  repo_root="$1"
  run_dir="$2"
  epoch_length="$3"
  block_time="$4"
  svc_port="$5"
  frontend_port="$6"
  frontend_host="$7"
  yaci_log="$8"
  vite_log="$9"
  svc_log="${10:-}"
  api_url="http://localhost:8080/api/v1/"
  admin_url="http://localhost:10000"

  mkdir -p "$run_dir"

  echo "Starting local Yaci devnet (${epoch_length}s epochs, block-time ${block_time}s) ..."
  start_devnet "$epoch_length" "$yaci_log" "$block_time"

  echo "Waiting for the devnet node, indexer and faucet (up to 150s) ..."
  wait_devnet_ready "$api_url" "$epoch_length" || { echo "✗ Devnet did not become ready." >&2; return 1; }

  node "$repo_root/devnet/scripts/set-env.mjs" >/dev/null
  ENV_PUBLISHED=1

  echo "Starting 4 block-producing stake pools (NORTH, TIDE, REEF, GULL) ..."
  sh "$repo_root/devnet/scripts/start-producers.sh" "$run_dir"

  INDEXER_URL="$api_url" YACI_ADMIN_URL="$admin_url" \
    node "$repo_root/off-chain/dist/cli.js" devnet-setup --out-dir "$run_dir"

  echo "Verifying all 4 producing pools are forging on one chain with node-1 ..."
  INDEXER_URL="$api_url" sh "$repo_root/devnet/scripts/start-producers.sh" --verify-chain "$run_dir" --startup

  if [ -n "$svc_log" ]; then
    if command -v setsid >/dev/null 2>&1; then
      INDEXER_URL="$api_url" YACI_ADMIN_URL="$admin_url" \
        setsid node "$repo_root/off-chain/dist/cli.js" devnet-service \
          --dir "$run_dir" --port "$svc_port" --interval 15 --chain-verified >"$svc_log" 2>&1 < /dev/null &
    else
      set -m 2>/dev/null
      INDEXER_URL="$api_url" YACI_ADMIN_URL="$admin_url" \
        node "$repo_root/off-chain/dist/cli.js" devnet-service \
          --dir "$run_dir" --port "$svc_port" --interval 15 --chain-verified >"$svc_log" 2>&1 < /dev/null &
      set +m
    fi
  else
    if command -v setsid >/dev/null 2>&1; then
      INDEXER_URL="$api_url" YACI_ADMIN_URL="$admin_url" \
        setsid node "$repo_root/off-chain/dist/cli.js" devnet-service \
          --dir "$run_dir" --port "$svc_port" --interval 15 --chain-verified < /dev/null &
    else
      set -m 2>/dev/null
      INDEXER_URL="$api_url" YACI_ADMIN_URL="$admin_url" \
        node "$repo_root/off-chain/dist/cli.js" devnet-service \
          --dir "$run_dir" --port "$svc_port" --interval 15 --chain-verified < /dev/null &
      set +m
    fi
  fi
  SVC_PID=$!
  wait_http_ready "http://127.0.0.1:${svc_port}/health" "$SVC_PID" "Devnet service" 30

  if command -v setsid >/dev/null 2>&1; then
    (
      cd "$repo_root/frontend"
      exec setsid env VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${svc_port}" \
        ./node_modules/.bin/vite --host "$frontend_host" --port "$frontend_port" --strictPort
    ) >"$vite_log" 2>&1 < /dev/null &
  else
    set -m 2>/dev/null
    (
      cd "$repo_root/frontend"
      exec env VIGIL_DEVNET_SERVICE_URL="http://127.0.0.1:${svc_port}" \
        ./node_modules/.bin/vite --host "$frontend_host" --port "$frontend_port" --strictPort
    ) >"$vite_log" 2>&1 < /dev/null &
    set +m
  fi
  VITE_PID=$!
  wait_http_ready "http://127.0.0.1:${frontend_port}/" "$VITE_PID" "Web app dev server" 30
}

# Stop every component started by start_devnet_stack, remove run_dir, and clear root .env.
stop_devnet_stack() {
  repo_root="$1"
  run_dir="$2"
  stop_process_group "${VITE_PID:-}"
  stop_process_group "${SVC_PID:-}"
  sh "$repo_root/devnet/scripts/start-producers.sh" --stop "$run_dir" 2>/dev/null || true
  stop_devnet
  rm -rf "$run_dir"
  if [ "${ENV_PUBLISHED:-0}" -eq 1 ]; then
    node "$repo_root/devnet/scripts/set-env.mjs" --clear >/dev/null 2>&1 || true
  fi
}

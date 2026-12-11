# Start, verify, or stop 4 extra Cardano block-producing pools (NORTH, TIDE, REEF, GULL)
# on a running Yaci DevKit devnet, using the cardano-node and cardano-cli binaries
# that Yaci already ships.
#
# Supports two layouts:
#   1. Docker shim layout (container `yaci-devnet`, /app/cardano-bin, /clusters/nodes/default/node)
#   2. Native npm CLI layout (@bloxbean/yaci-devkit, ~/.yaci-cli, socketPath from admin API)
#
# Usage:
#   sh devnet/scripts/start-producers.sh [run_dir]                 # starts 4 producers + restarts node-1 with full-mesh topology
#   sh devnet/scripts/start-producers.sh --verify-chain [run_dir]  # waits until all 5 tips agree (<=2) and all 4 pools appear on node-1
#   sh devnet/scripts/start-producers.sh --stop [run_dir]          # stops native/container producer nodes
set -eu

MODE="start"
case "${1:-}" in
  --stop)
    MODE="stop"
    shift
    ;;
  --verify-chain)
    MODE="verify"
    shift
    ;;
esac

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
RUN_DIR="${1:-$REPO_ROOT/devnet/.run}"
ADMIN_URL="${YACI_ADMIN_URL:-http://127.0.0.1:10000}"
API_URL="${INDEXER_URL:-http://127.0.0.1:8080/api/v1}"
API_URL="${API_URL%/}"

is_docker_yaci() {
  command -v docker >/dev/null 2>&1 &&
    [ "$(docker inspect -f '{{.State.Running}}' yaci-devnet 2>/dev/null || true)" = "true" ] &&
    docker exec yaci-devnet test -x /app/cardano-bin/cardano-node 2>/dev/null
}

if [ "$MODE" = "stop" ]; then
  if is_docker_yaci; then
    docker exec yaci-devnet sh -c 'for f in /tmp/vigil-bp/bp-*/node.pid /tmp/vigil-bp/node-1.pid; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true; done; rm -rf /tmp/vigil-bp /tmp/vigil-bps.json' 2>/dev/null || true
  fi
  if [ -d "$RUN_DIR/producers" ]; then
    for f in "$RUN_DIR"/producers/bp-*/node.pid "$RUN_DIR"/producers/node-1.pid; do
      [ -f "$f" ] || continue
      pid="$(cat "$f" 2>/dev/null || true)"
      if [ -n "$pid" ] && ps -p "$pid" -o comm= 2>/dev/null | grep -q cardano-node; then
        kill "$pid" 2>/dev/null || true
      fi
    done
  fi
  exit 0
fi

if [ "$MODE" = "verify" ]; then
  TOPO_META="$RUN_DIR/producers-topology.json"
  if [ ! -f "$TOPO_META" ]; then
    echo "✗ One-chain check failed: missing $TOPO_META (start-producers.sh has not run)." >&2
    exit 1
  fi
  TIMEOUT_SEC="${VERIFY_CHAIN_TIMEOUT_SEC:-300}"
  node -e '
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const metaPath = process.argv[1];
const apiUrl = process.argv[2].replace(/\/+$/, "");
const timeoutSec = Math.max(30, Number(process.argv[3] || 300));
const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));

function queryTip(socketPath) {
  const cliArgs = ["latest", "query", "tip", "--testnet-magic", String(meta.magic), "--socket-path", socketPath];
  let out;
  if (meta.mode === "docker") {
    out = execFileSync("docker", ["exec", meta.container, meta.cliBin, ...cliArgs], {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } else {
    out = execFileSync(meta.cliBin, cliArgs, {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  const parsed = JSON.parse(out);
  return {
    block: typeof parsed.block === "number" ? parsed.block : -1,
    epoch: typeof parsed.epoch === "number" ? parsed.epoch : -1,
    slot: typeof parsed.slot === "number" ? parsed.slot : -1,
  };
}

const byLeader = new Map();
const counts = new Map();
for (const p of meta.producers) {
  byLeader.set(p.poolHash.toLowerCase(), p.ticker);
  byLeader.set(p.poolId.toLowerCase(), p.ticker);
  counts.set(p.ticker, 0);
}

let lastScanned = 0;

async function scanStoreBlocks() {
  const latestRes = await fetch(`${apiUrl}/blocks/latest`, { signal: AbortSignal.timeout(5000) });
  if (!latestRes.ok) return null;
  const latest = await latestRes.json();
  const height = Number(latest.height ?? 0);
  const epoch = Number(latest.epoch ?? 0);
  for (let h = lastScanned + 1; h <= height; h++) {
    const res = await fetch(`${apiUrl}/blocks/${h}`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) break;
    const b = await res.json();
    const leader = typeof b.slot_leader === "string" ? b.slot_leader.toLowerCase() : "";
    const ticker = byLeader.get(leader);
    if (ticker) counts.set(ticker, (counts.get(ticker) || 0) + 1);
    lastScanned = h;
  }
  return { height, epoch };
}

(async () => {
  const start = Date.now();
  const deadline = start + timeoutSec * 1000;
  let lastLog = 0;
  let lastSummary = "no data yet";

  while (Date.now() < deadline) {
    const tips = {};
    const dead = [];
    try {
      tips["node-1"] = queryTip(meta.node1Socket);
    } catch {
      dead.push("node-1");
    }
    for (const p of meta.producers) {
      try {
        tips[p.ticker] = queryTip(p.socketPath);
      } catch {
        dead.push(p.ticker);
      }
    }

    let store = null;
    try {
      store = await scanStoreBlocks();
    } catch {
      store = null;
    }

    const tipBlocks = Object.entries(tips)
      .filter(([, t]) => t.block >= 0)
      .map(([name, t]) => [name, t.block]);
    const nums = tipBlocks.map(([, b]) => b);
    const spread = nums.length > 0 ? Math.max(...nums) - Math.min(...nums) : 999;
    const node1Tip = tips["node-1"] ? tips["node-1"].block : -1;
    const storeLag = store && node1Tip >= 0 ? Math.max(0, node1Tip - store.height) : 999;
    const missingPools = meta.producers.filter((p) => (counts.get(p.ticker) || 0) === 0).map((p) => p.ticker);
    const seenCount = meta.producers.length - missingPools.length;
    const epoch = store ? store.epoch : (tips["node-1"] ? tips["node-1"].epoch : -1);
    const countsText = meta.producers.map((p) => `${p.ticker}=${counts.get(p.ticker) || 0}`).join(", ");
    const tipsText = tipBlocks.map(([n, b]) => `${n}=${b}`).join(", ");
    lastSummary = `epoch ${epoch}, tips(${tipsText}${dead.length ? ", dead=" + dead.join("/") : ""}), spread=${spread}, indexerLag=${storeLag}, blocks(${countsText})`;

    if (dead.length === 0 && spread <= 2 && storeLag <= 2 && missingPools.length === 0) {
      const elapsed = Math.round((Date.now() - start) / 1000);
      console.log(
        `One chain verified in ${elapsed}s at epoch ${epoch}, height ${node1Tip} ` +
          `(tip spread ${spread}, indexer lag ${storeLag}; blocks on node-1: ${countsText})`,
      );
      process.exit(0);
    }

    const now = Date.now();
    if (now - lastLog >= 15000) {
      console.log(
        `Waiting for all ${meta.producers.length} producing pools on one chain ` +
          `(${seenCount}/${meta.producers.length} seen, ${lastSummary}) ...`,
      );
      lastLog = now;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }

  console.error(`✗ One-chain check failed after ${timeoutSec}s: ${lastSummary}.`);
  process.exit(1);
})();
' "$TOPO_META" "$API_URL" "$TIMEOUT_SEC"
  exit 0
fi

mkdir -p "$RUN_DIR"

# Shared inner producer launcher run either inside `yaci-devnet` or natively on the host.
PRODUCER_BODY='
set -eu
CLI="$1"
NODE="$2"
BASE_NODE="$3"
WORK_DIR="$4"
OUT_JSON="$5"
ADMIN_URL="$6"
MAGIC="${7:-42}"
SOCK="$BASE_NODE/node.sock"

mkdir -p "$WORK_DIR"
rm -rf "$WORK_DIR"/bp-* "$OUT_JSON"

# Read genesis parameters back from disk so the active-slot coefficient and k are visible at startup.
read_genesis_num() {
  grep -E "\"$1\"[[:space:]]*:" "$BASE_NODE/genesis/shelley-genesis.json" 2>/dev/null \
    | head -n 1 | sed -E "s/.*:[[:space:]]*([0-9.]+).*/\1/"
}
GEN_F=$(read_genesis_num activeSlotsCoeff)
GEN_K=$(read_genesis_num securityParam)
GEN_EPOCH=$(read_genesis_num epochLength)
GEN_SLOT=$(read_genesis_num slotLength)
echo "Genesis parameters (shelley-genesis.json): activeSlotsCoeff=${GEN_F:-?} securityParam=${GEN_K:-?} epochLength=${GEN_EPOCH:-?} slotLength=${GEN_SLOT:-?}"

# Strip EKG/Prometheus ports so extra nodes do not collide with node-1.
sed -e "/\"hasEKG\"/d" -e "/\"hasPrometheus\"/,/]/d" -e "s/\"TurnOnLogMetrics\": true/\"TurnOnLogMetrics\": false/" \
  "$BASE_NODE/configuration.json" > "$WORK_DIR/bp-config.json"

# Write a full-mesh P2P topology excluding self_port so every node holds 4 hot trustable peers.
write_topology() {
  topo_file="$1"
  self_port="$2"
  {
    printf "{\n  \"localRoots\": [{\n    \"accessPoints\": [\n"
    first=1
    for p in 3001 3011 3012 3013 3014; do
      if [ "$p" = "$self_port" ]; then continue; fi
      if [ "$first" -eq 0 ]; then printf ",\n"; fi
      printf "      { \"address\": \"127.0.0.1\", \"port\": %s }" "$p"
      first=0
    done
    printf "\n    ],\n    \"advertise\": false,\n    \"trustable\": true,\n    \"valency\": 4\n  }],\n  \"publicRoots\": [],\n  \"useLedgerAfterSlot\": -1\n}\n"
  } > "$topo_file"
}

wait_utxo() {
  addr="$1"
  for _ in $(seq 1 40); do
    out=$("$CLI" latest query utxo --address "$addr" --testnet-magic "$MAGIC" --socket-path "$SOCK" --output-json 2>/dev/null || \
          "$CLI" query utxo --address "$addr" --testnet-magic "$MAGIC" --socket-path "$SOCK" --output-json 2>/dev/null || true)
    txin=$(printf "%s\n" "$out" | grep -oE "\"[0-9a-f]{64}#[0-9]+\"" | head -n 1 | tr -d "\"")
    if [ -n "$txin" ]; then
      printf "%s\n" "$txin"
      return 0
    fi
    sleep 1
  done
  return 1
}

# Pass 1: generate keys/certs and fund all 4 producer owner addresses sequentially.
i=0
for spec in \
  "NORTH|North Star Pool|0.01|3011" \
  "TIDE|Tide Pool|0.03|3012" \
  "REEF|Reef Pool|0.08|3013" \
  "GULL|Gull Pool|0.20|3014"
do
  i=$((i + 1))
  ticker=$(printf "%s" "$spec" | cut -d"|" -f1)
  name=$(printf "%s" "$spec" | cut -d"|" -f2)
  margin=$(printf "%s" "$spec" | cut -d"|" -f3)
  port=$(printf "%s" "$spec" | cut -d"|" -f4)
  dir="$WORK_DIR/bp-$i"
  mkdir -p "$dir/keys" "$dir/db"
  ln -sf "$BASE_NODE/genesis" "$dir/genesis"
  cp "$WORK_DIR/bp-config.json" "$dir/configuration.json"
  write_topology "$dir/topology.json" "$port"

  "$CLI" latest node key-gen \
    --cold-verification-key-file "$dir/keys/cold.vkey" \
    --cold-signing-key-file "$dir/keys/cold.skey" \
    --operational-certificate-issue-counter-file "$dir/keys/cold.counter"
  "$CLI" latest node key-gen-VRF \
    --verification-key-file "$dir/keys/vrf.vkey" \
    --signing-key-file "$dir/keys/vrf.skey"
  "$CLI" latest node key-gen-KES \
    --verification-key-file "$dir/keys/kes.vkey" \
    --signing-key-file "$dir/keys/kes.skey"
  "$CLI" latest node issue-op-cert \
    --kes-verification-key-file "$dir/keys/kes.vkey" \
    --cold-signing-key-file "$dir/keys/cold.skey" \
    --operational-certificate-issue-counter "$dir/keys/cold.counter" \
    --kes-period 0 \
    --out-file "$dir/keys/opcert.cert"
  chmod 600 "$dir/keys/"*.skey

  "$CLI" latest address key-gen \
    --verification-key-file "$dir/keys/pay.vkey" \
    --signing-key-file "$dir/keys/pay.skey"
  "$CLI" latest stake-address key-gen \
    --verification-key-file "$dir/keys/stake.vkey" \
    --signing-key-file "$dir/keys/stake.skey"
  chmod 600 "$dir/keys/pay.skey" "$dir/keys/stake.skey"

  addr=$("$CLI" latest address build \
    --payment-verification-key-file "$dir/keys/pay.vkey" \
    --stake-verification-key-file "$dir/keys/stake.vkey" \
    --testnet-magic "$MAGIC")
  pool_hex=$("$CLI" latest stake-pool id --cold-verification-key-file "$dir/keys/cold.vkey" --output-format hex)
  pool_bech32=$("$CLI" latest stake-pool id --cold-verification-key-file "$dir/keys/cold.vkey" --output-format bech32)

  # Fund with 1,000,000 ADA owner stake so all 4 producers forge blocks every epoch.
  curl -sf -X POST "$ADMIN_URL/local-cluster/api/addresses/topup" \
    -H "Content-Type: application/json" \
    -d "{\"address\":\"$addr\",\"adaAmount\":1000000}" >/dev/null
  txin=$(wait_utxo "$addr")

  "$CLI" latest stake-address registration-certificate \
    --stake-verification-key-file "$dir/keys/stake.vkey" \
    --key-reg-deposit-amt 2000000 \
    --out-file "$dir/stake-reg.cert"
  "$CLI" latest stake-pool registration-certificate \
    --cold-verification-key-file "$dir/keys/cold.vkey" \
    --vrf-verification-key-file "$dir/keys/vrf.vkey" \
    --pool-pledge 10000000000 \
    --pool-cost 170000000 \
    --pool-margin "$margin" \
    --pool-reward-account-verification-key-file "$dir/keys/stake.vkey" \
    --pool-owner-stake-verification-key-file "$dir/keys/stake.vkey" \
    --pool-relay-ipv4 127.0.0.1 \
    --pool-relay-port "$port" \
    --testnet-magic "$MAGIC" \
    --out-file "$dir/pool-reg.cert"
  "$CLI" latest stake-address stake-delegation-certificate \
    --stake-verification-key-file "$dir/keys/stake.vkey" \
    --cold-verification-key-file "$dir/keys/cold.vkey" \
    --out-file "$dir/deleg.cert"

  cat > "$dir/meta.sh" <<META
TICKER="$ticker"
NAME="$name"
MARGIN="$margin"
PORT="$port"
ADDR="$addr"
TXIN="$txin"
POOL_HEX="$pool_hex"
POOL_BECH32="$pool_bech32"
META
done

# Avoid straddling an epoch boundary so all 4 pool registrations enter active stake in the same epoch.
tip_json=$("$CLI" latest query tip --testnet-magic "$MAGIC" --socket-path "$SOCK" 2>/dev/null || true)
slots_left=$(printf "%s\n" "$tip_json" | grep -E "\"slotsToEpochEnd\"[[:space:]]*:" | head -n 1 | sed -E "s/.*:[[:space:]]*([0-9]+).*/\1/")
if [ -n "$slots_left" ] && [ "$slots_left" -lt 8 ]; then
  sleep $((slots_left + 2))
fi

# Pass 2: submit all 4 pool registration transactions back-to-back and launch all 4 producers.
printf "[\n" > "$OUT_JSON"
for i in 1 2 3 4; do
  dir="$WORK_DIR/bp-$i"
  # shellcheck disable=SC1090
  . "$dir/meta.sh"

  "$CLI" latest transaction build \
    --testnet-magic "$MAGIC" \
    --socket-path "$SOCK" \
    --tx-in "$TXIN" \
    --change-address "$ADDR" \
    --certificate-file "$dir/stake-reg.cert" \
    --certificate-file "$dir/pool-reg.cert" \
    --certificate-file "$dir/deleg.cert" \
    --witness-override 3 \
    --out-file "$dir/tx.raw" >/dev/null
  "$CLI" latest transaction sign \
    --tx-body-file "$dir/tx.raw" \
    --signing-key-file "$dir/keys/pay.skey" \
    --signing-key-file "$dir/keys/stake.skey" \
    --signing-key-file "$dir/keys/cold.skey" \
    --testnet-magic "$MAGIC" \
    --out-file "$dir/tx.signed"
  "$CLI" latest transaction submit \
    --tx-file "$dir/tx.signed" \
    --testnet-magic "$MAGIC" \
    --socket-path "$SOCK" >/dev/null

  (
    cd "$dir"
    LD_LIBRARY_PATH="$(dirname "$NODE"):${LD_LIBRARY_PATH:-}" \
    nohup "$NODE" run \
      --config configuration.json \
      --topology topology.json \
      --database-path db \
      --socket-path node.sock \
      --shelley-kes-key ./keys/kes.skey \
      --shelley-vrf-key ./keys/vrf.skey \
      --shelley-operational-certificate ./keys/opcert.cert \
      --port "$PORT" > "$dir/node.log" 2>&1 < /dev/null &
    echo $! > "$dir/node.pid"
  )

  comma=","
  if [ "$i" -eq 4 ]; then comma=""; fi
  printf "  {\"ticker\":\"%s\",\"name\":\"%s\",\"poolId\":\"%s\",\"poolHash\":\"%s\",\"margin\":%s,\"fixedCost\":\"170000000\",\"pledge\":\"10000000000\",\"port\":%s,\"socketPath\":\"%s/node.sock\"}%s\n" \
    "$TICKER" "$NAME" "$POOL_BECH32" "$POOL_HEX" "$MARGIN" "$PORT" "$dir" "$comma" >> "$OUT_JSON"
done
printf "]\n" >> "$OUT_JSON"

# Wait until all 4 pool registration transactions are confirmed in a block (their
# funding UTxOs are spent) before restarting node-1, so none are lost from mempool.
for i in 1 2 3 4; do
  dir="$WORK_DIR/bp-$i"
  # shellcheck disable=SC1090
  . "$dir/meta.sh"
  confirmed=0
  for _ in $(seq 1 30); do
    out=$("$CLI" latest query utxo --address "$ADDR" --testnet-magic "$MAGIC" --socket-path "$SOCK" --output-json 2>/dev/null || true)
    if printf "%s\n" "$out" | grep -qE "\"[0-9a-f]{64}#[0-9]+\"" && ! printf "%s\n" "$out" | grep -q "\"$TXIN\""; then
      confirmed=1
      break
    fi
    sleep 1
  done
  if [ "$confirmed" -ne 1 ]; then
    echo "✗ Pool registration transaction for $TICKER did not confirm within 30s." >&2
    exit 1
  fi
done
sleep 2

# SIGHUP on node-1 reloads localRoots in logs without waking its P2P governor to dial new peers.
# Restart node-1 once with the full-mesh topology so it immediately establishes 4 hot outbound
# connections to 3011..3014; yaci-cli, ogmios, and yaci-store reconnect automatically.
write_topology "$BASE_NODE/topology.json" 3001
N1PID=$(ps -axo pid=,args= | awk "/[c]ardano-node.*--port 3001/{print \$1; exit}")
if [ -z "$N1PID" ]; then
  echo "✗ Could not find running node-1 (port 3001) to apply full-mesh topology." >&2
  exit 1
fi
N1CMD=$(ps -p "$N1PID" -o args= | sed "s/^[[:space:]]*//")
N1CWD="$BASE_NODE"
if [ -d "/proc/$N1PID/cwd" ]; then
  N1CWD=$(cd "/proc/$N1PID/cwd" && pwd -P)
fi

kill -TERM "$N1PID" 2>/dev/null || true
waited=0
while kill -0 "$N1PID" 2>/dev/null && [ "$waited" -lt 15 ]; do
  sleep 1
  waited=$((waited + 1))
done
if kill -0 "$N1PID" 2>/dev/null; then
  kill -KILL "$N1PID" 2>/dev/null || true
  sleep 1
fi
rm -f "$SOCK"

(
  cd "$N1CWD"
  LD_LIBRARY_PATH="$(dirname "$NODE"):${LD_LIBRARY_PATH:-}" \
  nohup sh -c "exec $N1CMD" >> "$WORK_DIR/node-1.log" 2>&1 < /dev/null &
  echo $! > "$WORK_DIR/node-1.pid"
)

# Wait for restarted node-1 and all 4 producers to answer query tip.
ready=0
for _ in $(seq 1 30); do
  if [ -S "$SOCK" ] && "$CLI" latest query tip --testnet-magic "$MAGIC" --socket-path "$SOCK" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "✗ Restarted node-1 did not reopen its socket within 30s." >&2
  exit 1
fi
for i in 1 2 3 4; do
  psock="$WORK_DIR/bp-$i/node.sock"
  pready=0
  for _ in $(seq 1 30); do
    if [ -S "$psock" ] && "$CLI" latest query tip --testnet-magic "$MAGIC" --socket-path "$psock" >/dev/null 2>&1; then
      pready=1
      break
    fi
    sleep 1
  done
  if [ "$pready" -ne 1 ]; then
    echo "✗ Producer bp-$i did not reopen its socket within 30s." >&2
    exit 1
  fi
done
'

if is_docker_yaci; then
  TOPO_MODE="docker"
  TOPO_CONTAINER="yaci-devnet"
  TOPO_CLI="/app/cardano-bin/cardano-cli"
  TOPO_NODE1_SOCK="/clusters/nodes/default/node/node.sock"
  TOPO_MAGIC="42"

  docker exec yaci-devnet sh -c "$PRODUCER_BODY" -- \
    "$TOPO_CLI" \
    /app/cardano-bin/cardano-node \
    /clusters/nodes/default/node \
    /tmp/vigil-bp \
    /tmp/vigil-bps.json \
    http://127.0.0.1:10000 \
    "$TOPO_MAGIC"
  docker exec yaci-devnet cat /tmp/vigil-bps.json > "$RUN_DIR/producers.json"
else
  info="$(curl -sf "$ADMIN_URL/local-cluster/api/admin/devnet")"
  socket_path="$(node -e "const d = JSON.parse(process.argv[1]); console.log(d.socketPath || '');" "$info")"
  magic="$(node -e "const d = JSON.parse(process.argv[1]); console.log(d.protocolMagic || 42);" "$info")"
  if [ -z "$socket_path" ] || [ ! -S "$socket_path" ]; then
    echo "✗ Could not find running Yaci cardano-node socket from $ADMIN_URL/local-cluster/api/admin/devnet" >&2
    exit 1
  fi
  base_node="$(dirname "$socket_path")"

  find_yaci_bin() {
    bin_name="$1"
    for d in "$HOME/.yaci-cli/cardano-node/bin" "$HOME/.yaci-cli/bin"; do
      if [ -x "$d/$bin_name" ]; then
        printf "%s\n" "$d/$bin_name"
        return 0
      fi
    done
    if [ -d "$HOME/.yaci-cli" ]; then
      for p in $(find "$HOME/.yaci-cli" -maxdepth 5 -type f -name "$bin_name" 2>/dev/null || true); do
        if [ -x "$p" ]; then
          printf "%s\n" "$p"
          return 0
        fi
      done
    fi
    command -v "$bin_name" 2>/dev/null || return 1
  }

  cli_bin="$(find_yaci_bin cardano-cli || true)"
  node_bin="$(find_yaci_bin cardano-node || true)"
  if [ -z "$cli_bin" ] || [ -z "$node_bin" ]; then
    echo "✗ Could not locate Yaci's bundled cardano-cli and cardano-node under $HOME/.yaci-cli" >&2
    exit 1
  fi

  TOPO_MODE="native"
  TOPO_CONTAINER=""
  TOPO_CLI="$cli_bin"
  TOPO_NODE1_SOCK="$socket_path"
  TOPO_MAGIC="$magic"

  sh -c "$PRODUCER_BODY" -- \
    "$cli_bin" \
    "$node_bin" \
    "$base_node" \
    "$RUN_DIR/producers" \
    "$RUN_DIR/producers.json" \
    "$ADMIN_URL" \
    "$magic"
fi

# Write topology metadata used by `--verify-chain` and devnet-service tip-lag checks.
node -e '
const fs = require("node:fs");
const [producersPath, outPath, mode, container, cliBin, node1Socket, magic] = process.argv.slice(1);
const producers = JSON.parse(fs.readFileSync(producersPath, "utf-8"));
const meta = {
  mode,
  container: container || undefined,
  cliBin,
  magic: Number(magic),
  node1Socket,
  producers: producers.map((p) => ({
    ticker: p.ticker,
    poolId: p.poolId,
    poolHash: p.poolHash,
    socketPath: p.socketPath,
  })),
};
fs.writeFileSync(outPath, JSON.stringify(meta, null, 2) + "\n");
' "$RUN_DIR/producers.json" "$RUN_DIR/producers-topology.json" \
  "$TOPO_MODE" "$TOPO_CONTAINER" "$TOPO_CLI" "$TOPO_NODE1_SOCK" "$TOPO_MAGIC"

# Wait for Yaci Store to finish its post-restart N2N reconnect (~8s backoff) and
# index at least 2 new blocks produced by the restarted node-1 (catching up to lag <= 1).
node -e '
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf-8"));
const apiUrl = process.argv[2].replace(/\/+$/, "");

function node1Block() {
  const cliArgs = ["latest", "query", "tip", "--testnet-magic", String(meta.magic), "--socket-path", meta.node1Socket];
  const out = meta.mode === "docker"
    ? execFileSync("docker", ["exec", meta.container, meta.cliBin, ...cliArgs], { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] })
    : execFileSync(meta.cliBin, cliArgs, { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] });
  return Number(JSON.parse(out).block ?? -1);
}

const restartBlock = node1Block();
const targetBlock = restartBlock >= 0 ? restartBlock + 2 : 2;
const deadline = Date.now() + 60000;
let lastStore = -1;
let lastNode1 = restartBlock;

(async () => {
  while (Date.now() < deadline) {
    try {
      const [res, n1] = await Promise.all([
        fetch(`${apiUrl}/blocks/latest`, { signal: AbortSignal.timeout(5000) }),
        Promise.resolve().then(() => { try { return node1Block(); } catch { return -1; } }),
      ]);
      if (n1 >= 0) lastNode1 = n1;
      if (res.ok) {
        const b = await res.json();
        const h = Number(b.height ?? -1);
        if (h >= 0) lastStore = h;
        if (lastStore >= targetBlock && lastNode1 >= 0 && lastNode1 - lastStore <= 1) {
          process.exit(0);
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.error(
    `✗ Yaci Store did not catch up after node-1 topology restart (store=${lastStore}, node-1=${lastNode1}, target>=${targetBlock}).`,
  );
  process.exit(1);
})();
' "$RUN_DIR/producers-topology.json" "$API_URL"

echo "Started 4 producing pools (NORTH, TIDE, REEF, GULL); wrote $RUN_DIR/producers.json"

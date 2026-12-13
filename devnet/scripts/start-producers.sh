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
#   sh devnet/scripts/start-producers.sh --verify-chain [run_dir]  # waits until all 5 tips agree (<=2) and all 4 pools forged in the last 2 completed epochs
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

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
HELPER="$SCRIPT_DIR/producers-helper.mjs"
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
  node "$HELPER" verify-chain "$TOPO_META" "$API_URL" "${VERIFY_CHAIN_TIMEOUT_SEC:-360}" "${2:-}"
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
BASE_REAL=$(cd "$BASE_NODE" && pwd -P)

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
  for poll in $(seq 0 "$2"); do
    [ "$poll" -eq 0 ] || sleep 1
    out=$("$CLI" latest query utxo --address "$addr" --testnet-magic "$MAGIC" --socket-path "$SOCK" --output-json 2>/dev/null) ||
      out=$("$CLI" query utxo --address "$addr" --testnet-magic "$MAGIC" --socket-path "$SOCK" --output-json 2>/dev/null) || continue
    if [ "$poll" -eq "$2" ] && [ "$(printf "%s" "$out" | tr -d "[:space:]")" = "{}" ]; then
      return 0
    fi
    txin=$(printf "%s\n" "$out" | grep -oE "\"[0-9a-f]{64}#[0-9]+\"" | head -n 1 | tr -d "\"")
    if [ -n "$txin" ]; then
      printf "%s\n" "$txin"
      return 0
    fi
  done
  return 1
}

fund_owner() {
  for attempt in 1 2 3; do
    # A failed request may still have funded the address.
    polls=40
    curl -sf --max-time 20 -X POST "$ADMIN_URL/local-cluster/api/addresses/topup" \
      -H "Content-Type: application/json" \
      -d "{\"address\":\"$1\",\"adaAmount\":1000000}" >/dev/null || polls=10
    txin=$(wait_utxo "$1" "$polls") || {
      echo "✗ Could not query the devnet node for the $2 owner address." >&2
      return 1
    }
    if [ -n "$txin" ]; then
      printf "%s\n" "$txin"
      return 0
    fi
  done
  echo "✗ The devnet faucet did not fund the owner address for $2 after $attempt attempts." >&2
  return 1
}

# Match only the cardano-node binary for Yaci node-1 (executable ends in cardano-node,
# port 3001, and running inside/referencing BASE_REAL); refuse if ambiguous.
find_yaci_node1() {
  matched=""
  count=0
  for pid in $(ps -axo pid=,ucomm=,args= | awk "\$2 ~ /(^|\\/)cardano-node\$/ && \$0 ~ /--port[[:space:]]+3001([[:space:]]|\$)/{print \$1}"); do
    args=$(ps -p "$pid" -o args= 2>/dev/null || true)
    [ -n "$args" ] || continue
    hit=0
    case "$args" in
      *"$BASE_REAL"*|*"$BASE_NODE"*) hit=1 ;;
    esac
    if [ "$hit" -eq 0 ] && [ -d "/proc/$pid/cwd" ]; then
      cwd=$(cd "/proc/$pid/cwd" 2>/dev/null && pwd -P || true)
      if [ "$cwd" = "$BASE_REAL" ]; then hit=1; fi
    elif [ "$hit" -eq 0 ] && command -v lsof >/dev/null 2>&1; then
      cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n "s/^n//p" | head -n 1 || true)
      if [ -n "$cwd" ] && [ "$(cd "$cwd" 2>/dev/null && pwd -P || true)" = "$BASE_REAL" ]; then hit=1; fi
    fi
    if [ "$hit" -eq 1 ]; then
      matched="${matched:+$matched }$pid"
      count=$((count + 1))
    fi
  done
  if [ "$count" -eq 0 ]; then
    echo "✗ Could not find Yaci node-1 (cardano-node --port 3001 in $BASE_REAL) to apply full-mesh topology." >&2
    return 1
  fi
  if [ "$count" -gt 1 ]; then
    echo "✗ Refusing to restart node-1: matched $count cardano-node processes in $BASE_REAL ($matched)." >&2
    return 1
  fi
  printf "%s\n" "$matched"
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
  txin=$(fund_owner "$addr" "$ticker")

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
# Restart Yaci node-1 once with the full-mesh topology so it opens 4 hot duplex peers to 3011..3014.
write_topology "$BASE_NODE/topology.json" 3001
N1PID=$(find_yaci_node1)
N1CMD=$(ps -p "$N1PID" -o args= | sed "s/^[[:space:]]*//")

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
  cd "$BASE_REAL"
  LD_LIBRARY_PATH="$(dirname "$NODE"):${LD_LIBRARY_PATH:-}" \
  nohup sh -c "exec $N1CMD" >> "$WORK_DIR/node-1.log" 2>&1 < /dev/null &
  echo $! > "$WORK_DIR/node-1.pid"
)

# Wait for restarted node-1 and all 4 producers to answer query tip.
for sock in "$SOCK" "$WORK_DIR/bp-1/node.sock" "$WORK_DIR/bp-2/node.sock" "$WORK_DIR/bp-3/node.sock" "$WORK_DIR/bp-4/node.sock"; do
  ready=0
  for _ in $(seq 1 30); do
    if [ -S "$sock" ] && "$CLI" latest query tip --testnet-magic "$MAGIC" --socket-path "$sock" >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 1
  done
  if [ "$ready" -ne 1 ]; then
    echo "✗ Node socket did not become ready within 30s: $sock" >&2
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

node "$HELPER" write-meta \
  "$RUN_DIR/producers.json" "$RUN_DIR/producers-topology.json" \
  "$TOPO_MODE" "$TOPO_CONTAINER" "$TOPO_CLI" "$TOPO_NODE1_SOCK" "$TOPO_MAGIC"

node "$HELPER" wait-store "$RUN_DIR/producers-topology.json" "$API_URL"

echo "Started 4 producing pools (NORTH, TIDE, REEF, GULL); wrote $RUN_DIR/producers.json"

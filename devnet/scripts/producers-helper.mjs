// Node helper for `devnet/scripts/start-producers.sh`:
//   - write-meta <producers.json> <out.json> <mode> <container> <cliBin> <node1Sock> <magic>
//   - wait-store <topology-meta.json> <apiUrl>
//   - verify-chain <topology-meta.json> <apiUrl> [timeoutSec]
import { execFileSync } from "node:child_process";
import fs from "node:fs";

function queryTip(meta, socketPath) {
  const cliArgs = [
    "latest",
    "query",
    "tip",
    "--testnet-magic",
    String(meta.magic),
    "--socket-path",
    socketPath,
  ];
  const out =
    meta.mode === "docker"
      ? execFileSync("docker", ["exec", meta.container, meta.cliBin, ...cliArgs], {
          encoding: "utf-8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : execFileSync(meta.cliBin, cliArgs, {
          encoding: "utf-8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        });
  const parsed = JSON.parse(out);
  return {
    block: typeof parsed.block === "number" ? parsed.block : -1,
    epoch: typeof parsed.epoch === "number" ? parsed.epoch : -1,
    slot: typeof parsed.slot === "number" ? parsed.slot : -1,
  };
}

function cmdWriteMeta(args) {
  const [producersPath, outPath, mode, container, cliBin, node1Socket, magic] = args;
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
  fs.writeFileSync(outPath, `${JSON.stringify(meta, null, 2)}\n`);
}

async function cmdWaitStore(args) {
  const [metaPath, rawApiUrl] = args;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  const apiUrl = rawApiUrl.replace(/\/+$/, "");

  const restartBlock = queryTip(meta, meta.node1Socket).block;
  const targetBlock = restartBlock >= 0 ? restartBlock + 2 : 2;
  const deadline = Date.now() + 60_000;
  let lastStore = -1;
  let lastNode1 = restartBlock;

  while (Date.now() < deadline) {
    try {
      const [res, n1] = await Promise.all([
        fetch(`${apiUrl}/blocks/latest`, { signal: AbortSignal.timeout(5000) }),
        Promise.resolve().then(() => {
          try {
            return queryTip(meta, meta.node1Socket).block;
          } catch {
            return -1;
          }
        }),
      ]);
      if (n1 >= 0) lastNode1 = n1;
      if (res.ok) {
        const b = await res.json();
        const h = Number(b.height ?? -1);
        if (h >= 0) lastStore = h;
        if (lastStore >= targetBlock && lastNode1 >= 0 && lastNode1 - lastStore <= 1) {
          return;
        }
      }
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  console.error(
    `✗ Yaci Store did not catch up after node-1 topology restart (store=${lastStore}, node-1=${lastNode1}, target>=${targetBlock}).`,
  );
  process.exit(1);
}

async function cmdVerifyChain(args) {
  const [metaPath, rawApiUrl, rawTimeout] = args;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  const apiUrl = rawApiUrl.replace(/\/+$/, "");
  const timeoutSec = Math.max(30, Number(rawTimeout || 360));

  const byLeader = new Map();
  const blocksByEpoch = new Map();
  const totalCounts = new Map();
  for (const p of meta.producers) {
    byLeader.set(p.poolHash.toLowerCase(), p.ticker);
    byLeader.set(p.poolId.toLowerCase(), p.ticker);
    blocksByEpoch.set(p.ticker, new Map());
    totalCounts.set(p.ticker, 0);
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
      const bEpoch = Number(b.epoch ?? -1);
      const ticker = byLeader.get(leader);
      if (ticker && bEpoch >= 0) {
        const perEpoch = blocksByEpoch.get(ticker);
        perEpoch.set(bEpoch, (perEpoch.get(bEpoch) || 0) + 1);
        totalCounts.set(ticker, (totalCounts.get(ticker) || 0) + 1);
      }
      lastScanned = h;
    }
    return { height, epoch };
  }

  const start = Date.now();
  const deadline = start + timeoutSec * 1000;
  let lastLog = 0;
  let lastSummary = "no data yet";

  while (Date.now() < deadline) {
    const tips = {};
    const dead = [];
    try {
      tips["node-1"] = queryTip(meta, meta.node1Socket);
    } catch {
      dead.push("node-1");
    }
    for (const p of meta.producers) {
      try {
        tips[p.ticker] = queryTip(meta, p.socketPath);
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
    const epoch = store ? store.epoch : tips["node-1"] ? tips["node-1"].epoch : -1;

    // Require every producing pool to have forged at least 1 real block on node-1's chain
    // in each of the last two completed epochs so all 4 are genuinely eligible (liveEpochs=2)
    // without fabricating simulated block counts.
    const prev1 = epoch - 1;
    const prev2 = epoch - 2;
    const readyPools =
      epoch >= 2
        ? meta.producers.filter((p) => {
            const perEpoch = blocksByEpoch.get(p.ticker);
            return (perEpoch.get(prev1) || 0) >= 1 && (perEpoch.get(prev2) || 0) >= 1;
          })
        : [];
    const countsText = meta.producers
      .map((p) => {
        const perEpoch = blocksByEpoch.get(p.ticker);
        const c2 = prev2 >= 0 ? perEpoch.get(prev2) || 0 : 0;
        const c1 = prev1 >= 0 ? perEpoch.get(prev1) || 0 : 0;
        const c0 = epoch >= 0 ? perEpoch.get(epoch) || 0 : 0;
        return `${p.ticker}=${c2}/${c1}/${c0}(tot ${totalCounts.get(p.ticker) || 0})`;
      })
      .join(", ");
    const tipsText = tipBlocks.map(([n, b]) => `${n}=${b}`).join(", ");
    lastSummary = `epoch ${epoch}, tips(${tipsText}${
      dead.length ? `, dead=${dead.join("/")}` : ""
    }), spread=${spread}, indexerLag=${storeLag}, blocks[ep-2/ep-1/ep](${countsText})`;

    if (dead.length === 0 && spread <= 2 && storeLag <= 2 && readyPools.length === meta.producers.length) {
      const elapsed = Math.round((Date.now() - start) / 1000);
      console.log(
        `One chain verified in ${elapsed}s at epoch ${epoch}, height ${node1Tip} ` +
          `(tip spread ${spread}, indexer lag ${storeLag}; ${countsText})`,
      );
      return;
    }

    const now = Date.now();
    if (now - lastLog >= 15_000) {
      console.log(
        `Waiting for all ${meta.producers.length} producing pools on one chain ` +
          `(${readyPools.length}/${meta.producers.length} ready over 2 completed epochs, ${lastSummary}) ...`,
      );
      lastLog = now;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }

  console.error(`✗ One-chain check failed after ${timeoutSec}s: ${lastSummary}.`);
  process.exit(1);
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case "write-meta":
    cmdWriteMeta(rest);
    break;
  case "wait-store":
    await cmdWaitStore(rest);
    break;
  case "verify-chain":
    await cmdVerifyChain(rest);
    break;
  default:
    console.error(`Unknown producers-helper command: ${cmd ?? "(none)"}`);
    process.exit(2);
}

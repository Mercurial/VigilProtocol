// Node helper for `devnet/scripts/start-producers.sh`:
//   - write-meta <producers.json> <out.json> <mode> <container> <cliBin> <node1Sock> <magic>
//   - wait-store <topology-meta.json> <apiUrl>
//   - verify-chain <topology-meta.json> <apiUrl> [timeoutSec] [--startup]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { recoverStore } from "./recover-store.mjs";
import { createStartupGuard, isBlockHeight, storeHasCaughtUp } from "./store-readiness.mjs";

function queryTip(meta, socketPath, timeout = 5000) {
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
          timeout,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : execFileSync(meta.cliBin, cliArgs, {
          encoding: "utf-8",
          timeout,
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

async function probeStore(apiUrl, timeout) {
  try {
    const res = await fetch(`${apiUrl}/blocks/latest`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const height = (await res.json())?.height;
    return isBlockHeight(height) ? { height } : { error: "invalid height" };
  } catch (error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return { error: "probe timed out" };
    return { error: error instanceof SyntaxError ? "invalid JSON" : "probe failed" };
  }
}

async function cmdWaitStore(args) {
  const [metaPath, rawApiUrl] = args;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  const apiUrl = rawApiUrl.replace(/\/+$/, "");

  const restartBlock = queryTip(meta, meta.node1Socket).block;
  const targetBlock = restartBlock >= 0 ? restartBlock + 2 : 2;
  const deadline = performance.now() + 60_000;
  let nextLog = 0;
  let lastSample = "no paired sample";

  while (performance.now() < deadline) {
    const timeout = Math.max(1, Math.min(5000, Math.ceil(deadline - performance.now())));
    const [store, node] = await Promise.all([
      probeStore(apiUrl, timeout),
      Promise.resolve().then(() => {
        try {
          const height = queryTip(meta, meta.node1Socket, timeout).block;
          return isBlockHeight(height) ? { height } : { error: "invalid tip" };
        } catch (error) {
          return { error: error.code === "ETIMEDOUT" ? "tip query timed out" : "tip query failed" };
        }
      }),
    ]);
    if (storeHasCaughtUp(store.height, node.height, targetBlock)) return;

    lastSample = `indexer=${store.height ?? store.error}, node-1=${node.height ?? node.error}`;
    if (store.height !== undefined && node.height !== undefined) {
      lastSample += `, lag=${node.height - store.height}`;
    }
    const now = performance.now();
    if (now >= nextLog) {
      console.log(`Waiting for the indexer after node-1 restart (${lastSample}; target>=${targetBlock}) ...`);
      nextLog = now + 10_000;
    }
    await new Promise((r) => setTimeout(r, Math.min(1500, Math.max(0, deadline - now))));
  }

  console.error(
    `✗ The indexer did not catch up within 60s after node-1 topology restart (${lastSample}; target>=${targetBlock}, within 1 block of node-1).`,
  );
  console.error("Check the indexer and node-1 logs. After this stack has stopped, rerun the startup command.");
  process.exit(1);
}

async function cmdVerifyChain(args) {
  const [metaPath, rawApiUrl, rawTimeout, phase] = args;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
  const apiUrl = rawApiUrl.replace(/\/+$/, "");
  const timeoutSec = Math.max(30, Number(rawTimeout || 360));

  if (!await verifyChain({ meta, apiUrl, timeoutSec, phase })) process.exitCode ||= 1;
}

export async function verifyChain({
  meta, apiUrl, timeoutSec, phase, tip = queryTip, request = fetch, restart = recoverStore,
  now = () => performance.now(), wait = sleep,
}) {
  // Never restart on a standalone verification or for a custom indexer.
  const startup = phase === "--startup" && ["http://localhost:8080/api/v1", "http://127.0.0.1:8080/api/v1"].includes(apiUrl)
    ? createStartupGuard() : null;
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
  let rawHeight;

  async function scanStoreBlocks() {
    rawHeight = undefined;
    const latestRes = await request(`${apiUrl}/blocks/latest`, { signal: AbortSignal.timeout(5000) });
    if (!latestRes.ok) return null;
    const latest = await latestRes.json();
    if (!isBlockHeight(latest?.height)) return null;
    const height = latest.height;
    rawHeight = height;
    const epoch = Number(latest.epoch ?? 0);
    for (let h = lastScanned + 1; h <= height; h++) {
      const res = await request(`${apiUrl}/blocks/${h}`, { signal: AbortSignal.timeout(3000) });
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

  const start = now();
  const deadline = start + timeoutSec * 1000;
  let lastLog = -Infinity;
  let lastSummary = "no data yet";

  // A restart can finish just after the deadline. Check that attempt on fresh
  // tips, not on the lag that triggered it. Never extend the normal wait loop.
  let recheck = false;
  while (recheck || now() < deadline) {
    recheck = false;
    const tips = {};
    const dead = [];
    try {
      tips["node-1"] = tip(meta, meta.node1Socket);
    } catch {
      dead.push("node-1");
    }
    for (const p of meta.producers) {
      try {
        tips[p.ticker] = tip(meta, p.socketPath);
      } catch {
        dead.push(p.ticker);
      }
    }

    let store = null;
    try {
      store = await scanStoreBlocks();
    } catch (err) {
      if (rawHeight === undefined && err.cause?.code === "ECONNREFUSED") rawHeight = null;
    }

    const tipBlocks = Object.entries(tips)
      .filter(([, t]) => isBlockHeight(t.block))
      .map(([name, t]) => [name, t.block]);
    const nums = tipBlocks.map(([, b]) => b);
    const spread = nums.length > 0 ? Math.max(...nums) - Math.min(...nums) : 999;
    const agree = dead.length === 0 && nums.length === 5 && spread <= 2;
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

    if (agree && storeLag <= 2 && readyPools.length === meta.producers.length) {
      const elapsed = Math.round((now() - start) / 1000);
      console.log(
        `One chain verified in ${elapsed}s at epoch ${epoch}, height ${node1Tip} ` +
          `(tip spread ${spread}, indexer lag ${storeLag}; ${countsText})`,
      );
      return true;
    }

    const sampledAt = now();
    if (sampledAt >= deadline) break;
    if (startup?.shouldRestart(node1Tip, rawHeight, agree, sampledAt)) {
      console.log(`The nodes are advancing but the indexer has not kept up for 60s. Restarting it (attempt ${startup.attempts}/2).`);
      try {
        await restart({ startupHeight: rawHeight, log: () => {} });
        recheck = true;
      } catch (err) {
        console.warn(`Indexer restart: ${err.message}`);
      }
      if (process.exitCode) return;
      continue;
    }

    if (sampledAt - lastLog >= 15_000) {
      console.log(
        `Waiting for all ${meta.producers.length} producing pools on one chain ` +
          `(${readyPools.length}/${meta.producers.length} ready over 2 completed epochs, ${lastSummary}) ...`,
      );
      lastLog = sampledAt;
    }
    await wait(3000);
  }

  const note = startup?.attempts ? ` Indexer restarts attempted: ${startup.attempts}.` : "";
  console.error(`✗ One-chain check failed after ${timeoutSec}s: ${lastSummary}.${note}`);
  return false;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === import.meta.filename) {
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
}

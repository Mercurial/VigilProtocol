import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isBlockHeight } from "./store-readiness.mjs";

const admin = "http://127.0.0.1:10000/local-cluster/api/admin";
const latest = "http://127.0.0.1:8080/api/v1/blocks/latest";

// Publish the lock and its PID together: rename cannot replace a nonempty directory.
function acquire(lock) {
  const claim = mkdtempSync(`${lock}.`);
  const busy = new Error("A Store recovery is already running.");
  try {
    mkdirSync(join(claim, String(process.pid)));
    try {
      renameSync(claim, lock);
    } catch (err) {
      if (err.code !== "EEXIST" && err.code !== "ENOTEMPTY") throw err;
      const [owner] = readdirSync(lock);
      if (!/^[1-9]\d*$/.test(owner)) throw busy;
      let dead = false;
      try { process.kill(Number(owner), 0); } catch (e) { dead = e.code === "ESRCH"; }
      if (!dead) throw busy;
      // Remove only the dead PID marker, never a competing waiter's new lock.
      try {
        rmdirSync(join(lock, owner));
        renameSync(claim, lock);
      } catch { throw busy; }
    }
  } catch (err) {
    rmSync(claim, { recursive: true, force: true });
    throw err;
  }
  return () => {
    renameSync(lock, claim);
    rmSync(claim, { recursive: true });
  };
}

// Only the operator invokes this, from a second terminal. No admin route in the app.
export async function recoverStore(options = {}) {
  const release = acquire(options.lock ?? join(tmpdir(), "vigil-devnet-recover-store.lock"));
  function interrupt(signal) {
    release();
    process.exit(signal === "SIGINT" ? 130 : 143);
  }
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    await restart(options);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    release();
  }
}

async function restart({ request = fetch, wait = sleep, now = () => performance.now(), log = console.log }) {
  const get = (url, timeout = 3000) => request(url, { redirect: "error", signal: AbortSignal.timeout(timeout) });
  async function read(url) {
    const res = await get(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  async function nodeTip() {
    const { tips } = await read(`${admin}/devnet/tip`);
    return tips.find((tip) => tip.nodeName === "node-1")?.blockNumber;
  }
  async function post(action, timeout) {
    const res = await request(`${admin}/yaci-store/${action}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error(`Store ${action} failed (HTTP ${res.status}).`);
  }

  const health = await read("http://127.0.0.1:8787/health").catch(() => null);
  const { state, storeBlock } = health?.indexer ?? {};
  if (!isBlockHeight(storeBlock) || state === "starting") {
    throw new Error("No ready local devnet. Wait for just dev to finish starting.");
  }
  if (state !== "stalled" && state !== "unreachable") {
    throw new Error("No indexer problem reported. Leaving the Store running.");
  }
  const node = await nodeTip().catch(() => null);
  if (!isBlockHeight(node)) throw new Error("Cannot read node-1. Leaving the Store alone.");
  const current = await read(latest).catch(() => null);
  if (isBlockHeight(current?.height) && (current.height !== storeBlock || node - current.height <= 3)) {
    throw new Error("Indexer tip changed or is near node-1. Check again before restarting.");
  }

  log("Stopping the local Yaci Store only…");
  await post("stop", 20_000);
  // A dropped pooled connection isn't evidence of a stopped listener. Require
  // a refused new connection, even if DevKit's stop endpoint returned 200.
  let down = false;
  for (let attempt = 0; attempt < 4 && !down; attempt++) {
    if (attempt) await wait(200);
    down = await get(latest, 1000).then(() => false, (err) => err.cause?.code === "ECONNREFUSED");
  }
  if (!down) throw new Error("Could not verify that the Store stopped. Not starting a second copy.");

  log("Starting the Store and waiting for it to catch up…");
  const deadline = now() + 90_000;
  await post("start", 90_000);
  let first;
  while (now() < deadline) {
    const [block, tip] = await Promise.all([read(latest).catch(() => null), nodeTip().catch(() => null)]);
    if (isBlockHeight(block?.height) && isBlockHeight(tip)) {
      first ??= block.height;
      if (block.height > Math.max(storeBlock, first) && Math.abs(tip - block.height) <= 3) {
        log(`Indexer recovered at block ${block.height} (node-1: ${tip}).`);
        return;
      }
    }
    await wait(1000);
  }
  throw new Error("Store did not advance and catch up to node-1 within 90 seconds.");
}

if (process.argv[1] === import.meta.filename) {
  recoverStore().catch((err) => {
    console.error(`Indexer recovery: ${err.message}`);
    process.exitCode = 1;
  });
}

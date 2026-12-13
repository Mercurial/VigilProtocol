import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isBlockHeight } from "./store-readiness.mjs";

// DevKit is shared across checkouts and shells, regardless of TMPDIR.
export const recoveryLock = "/tmp/vigil-devnet-recover-store.lock";
const cooldownMs = 90_000;
const admin = "http://127.0.0.1:10000/local-cluster/api/admin";
const latest = "http://127.0.0.1:8080/api/v1/blocks/latest";

// Publish the lock and its PID together: rename cannot replace a nonempty directory.
function acquire(lock) {
  const claim = mkdtempSync(`${lock}.`);
  const busy = new Error("An indexer recovery is already running.");
  try {
    mkdirSync(join(claim, String(process.pid)));
    try {
      renameSync(claim, lock);
    } catch (err) {
      if (err.code !== "EEXIST" && err.code !== "ENOTEMPTY") throw err;
      const [owner] = readdirSync(lock);
      const match = /^([1-9]\d*)(?:\.(\d+))?$/.exec(owner);
      if (!match) throw busy;
      let dead = false;
      try { process.kill(Number(match[1]), 0); } catch (e) { dead = e.code === "ESRCH"; }
      if (!dead) throw busy;
      // A dead client doesn't mean DevKit finished its POST. This timestamp is
      // shared across processes; the verification deadline below is monotonic.
      if (match[2]) {
        const remaining = Math.ceil((Number(match[2]) + cooldownMs - Date.now()) / 1000);
        if (remaining > 0) throw new Error(`An indexer restart may still be running. Try again in ${remaining} seconds.`);
      }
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
  let marker = String(process.pid);
  return {
    mark(when) {
      const next = when ? `${process.pid}.${when}` : String(process.pid);
      renameSync(join(lock, marker), join(lock, next));
      marker = next;
    },
    release() {
      renameSync(lock, claim);
      rmSync(claim, { recursive: true });
    },
  };
}

// Used only by startup verification and the manual command, never exposed by the app.
export async function recoverStore({
  startupHeight, startupDeadline = Infinity,
  request = fetch, wait = sleep, now = () => performance.now(), log = console.log, lock = recoveryLock,
} = {}) {
  const owner = acquire(lock);
  let phase = "preflight";
  let interrupted = 0;
  let uncertain = false;
  function interrupt(signal) {
    if (interrupted) return;
    interrupted = signal === "SIGINT" ? 130 : 143;
    if (phase === "restart") {
      log("Finishing the indexer restart, please wait…");
      return;
    }
    owner.release();
    process.exit(interrupted);
  }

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
    owner.mark(Date.now());
    let res;
    try {
      res = await request(`${admin}/yaci-store/${action}`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout),
      });
      await res.text();
    } catch {
      uncertain = true;
      owner.mark(Date.now());
      throw new Error(`Could not confirm the indexer ${action}. Try again in ${cooldownMs / 1000} seconds.`);
    }
    if (!res.ok) throw new Error(`Could not ${action} the indexer (HTTP ${res.status}).`);
  }

  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    let storeBlock = startupHeight;
    if (startupHeight === undefined) {
      const health = await read("http://127.0.0.1:8787/health").catch(() => null);
      const state = health?.indexer?.state;
      storeBlock = health?.indexer?.storeBlock;
      if (!isBlockHeight(storeBlock) || state === "starting") {
        throw new Error("No ready local devnet. Wait for just dev to finish starting.");
      }
      if (state !== "stalled" && state !== "unreachable") {
        throw new Error("No indexer problem reported. Nothing restarted.");
      }
    }
    const node = await nodeTip().catch(() => null);
    if (!isBlockHeight(node)) throw new Error("Cannot read node-1. Nothing restarted.");
    const refused = Symbol();
    const current = await read(latest).catch((err) => err.cause?.code === "ECONNREFUSED" ? refused : null);
    if (current !== refused) {
      if (!isBlockHeight(current?.height)) {
        const advice = startupHeight === undefined ? " If the warning stays, restart just dev." : "";
        throw new Error(`Cannot verify the indexer tip. Nothing restarted.${advice}`);
      }
      if (current.height !== storeBlock || node - current.height < (startupHeight === undefined ? 4 : 10)) {
        throw new Error("The indexer has moved or caught up. Nothing restarted.");
      }
    }

    log("Stopping only the local indexer (Yaci Store)…");
    phase = "restart";
    await post("stop", 20_000);
    // A dropped pooled connection isn't evidence of a stopped listener. Require
    // a refused new connection, even if DevKit's stop endpoint returned 200.
    let down = false;
    for (let attempt = 0; attempt < 4 && !down; attempt++) {
      if (attempt) await wait(200);
      down = await get(latest, 1000).then(() => false, (err) => err.cause?.code === "ECONNREFUSED");
    }
    if (!down) throw new Error("Could not verify that the indexer stopped. Not starting a second copy.");

    log("Starting the indexer and waiting for it to catch up…");
    const start = now();
    const startMs = Math.max(1, Math.min(90_000, Math.floor(startupDeadline - start)));
    const deadline = start + startMs;
    await post("start", startMs);
    phase = "verify";
    owner.mark();
    if (interrupted) return;
    let first;
    while (now() < deadline) {
      const [block, tip] = await Promise.all([read(latest).catch(() => null), nodeTip().catch(() => null)]);
      if (isBlockHeight(block?.height) && isBlockHeight(tip)) {
        first ??= block.height;
        if (block.height > Math.max(storeBlock ?? 0, first) && Math.abs(tip - block.height) <= 3) {
          log(`Indexer recovered at block ${block.height} (node-1: ${tip}).`);
          return;
        }
      }
      await wait(1000);
    }
    throw new Error(`The indexer did not advance and catch up to node-1 within ${Math.ceil(startMs / 1000)} seconds.`);
  } catch (err) {
    if (phase === "preflight" || startupHeight !== undefined) throw err;
    throw new Error(`${err.message} The indexer may still be down. Leave just dev running, check its logs, ` +
      "then retry just devnet-recover-store if the warning persists.", { cause: err });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    if (!uncertain) owner.release();
    if (interrupted) process.exitCode = interrupted;
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename) {
  if (process.argv.length > 2) {
    console.error("Usage: just devnet-recover-store");
    process.exit(2);
  }
  recoverStore().catch((err) => {
    console.error(`Indexer recovery: ${err.message}`);
    process.exitCode = 1;
  });
}

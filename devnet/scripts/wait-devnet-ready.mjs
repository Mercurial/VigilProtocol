import { existsSync, realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { recoverStore } from "./recover-store.mjs";
import { createStartupGuard, isBlockHeight } from "./store-readiness.mjs";

const admin = "http://localhost:10000/local-cluster/api";
const probeAddress = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
const refused = Symbol();

export async function waitDevnetReady({
  apiUrl, expectedEpoch, request = fetch, restart = recoverStore,
  now = () => performance.now(), wait = sleep,
}) {
  const local = ["http://localhost:8080/api/v1/", "http://127.0.0.1:8080/api/v1/"].includes(apiUrl);
  const guard = local ? createStartupGuard() : null;
  const normalDeadline = now() + 150_000;
  let deadline = normalDeadline;
  const signal = (ms) => AbortSignal.timeout(Math.max(1, Math.min(ms, Math.ceil(deadline - now()))));
  async function read(url) {
    try {
      const res = await request(url, { signal: signal(5000) });
      if (res.ok) return await res.json();
    } catch (err) {
      if (err.cause?.code === "ECONNREFUSED") return refused;
    }
  }

  let first;
  let chainReady = false;
  let lastFaucet = "no response";
  while (now() < deadline) {
    if (!chainReady) {
      const [block, tip, info] = await Promise.all([
        read(`${apiUrl}blocks/latest`), read(`${admin}/admin/devnet/tip`),
        expectedEpoch ? read(`${admin}/admin/devnet`) : null,
      ]);
      const epochOk = !expectedEpoch || Number(info?.epochLength) === expectedEpoch;
      const node = Array.isArray(tip?.tips) ? tip.tips.find((t) => t?.nodeName === "node-1")?.blockNumber : undefined;
      const store = block === refused ? null : block?.height ?? undefined;
      if (epochOk && isBlockHeight(node) && isBlockHeight(store)) {
        first ??= { node, store };
        chainReady = node > first.node && store >= first.node && store > first.store;
      }
      const sampledAt = now();
      if (!chainReady && sampledAt < normalDeadline && guard?.shouldRestart(node, store, epochOk, sampledAt)) {
        // Allow one shared extension for the stop/start and a fresh readiness check.
        deadline = normalDeadline + 45_000;
        console.log(`The indexer has stalled for 60s. Restarting it (attempt ${guard.attempts}/2).`);
        try {
          await restart({ startupHeight: store, startupDeadline: deadline - 5000, log: () => {} });
        } catch (err) {
          console.warn(`Indexer restart: ${err.message}`);
        }
        if (process.exitCode) return;
        first = undefined;
        continue;
      }
    }
    if (chainReady && now() < deadline) {
      try {
        const res = await request(`${admin}/addresses/topup`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: probeAddress, adaAmount: 2 }), signal: signal(20_000),
        });
        if (res.ok) return;
        lastFaucet = `HTTP ${res.status} ${await res.text()}`;
      } catch (err) { lastFaucet = String(err); }
    }
    await wait(Math.max(0, Math.min(3000, deadline - now())));
  }
  throw new Error(chainReady
    ? `timed out waiting for the devnet faucet (last response: ${lastFaucet})`
    : "timed out waiting for the devnet node and indexer");
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename) {
  waitDevnetReady({ apiUrl: process.argv[2], expectedEpoch: Number(process.argv[3]) }).catch((err) => {
    console.error(err.message);
    process.exitCode ||= 1;
  });
}

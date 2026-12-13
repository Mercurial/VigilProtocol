import assert from "node:assert/strict";
import { test } from "node:test";
import { waitDevnetReady } from "./wait-devnet-ready.mjs";
import { verifyChain } from "./producers-helper.mjs";
import { createStartupGuard, storeHasCaughtUp } from "./store-readiness.mjs";

test("Store reaches the post-restart target and is within one block of node-1", () => {
  assert.equal(storeHasCaughtUp(38, 38, 38), true);
  assert.equal(storeHasCaughtUp(38, 39, 38), true);
  assert.equal(storeHasCaughtUp(39, 38, 38), true);
  assert.equal(storeHasCaughtUp(37, 37, 38), false);
  assert.equal(storeHasCaughtUp(38, 40, 38), false);
  assert.equal(storeHasCaughtUp(40, 38, 38), false);
});

test("both probes must provide a valid height in the same poll", () => {
  for (const invalid of [undefined, null, -1, 38.5, "38", NaN, Infinity]) {
    assert.equal(storeHasCaughtUp(invalid, 38, 38), false);
    assert.equal(storeHasCaughtUp(38, invalid, 38), false);
  }
});

test("healthy and slow-but-advancing indexers never trigger startup recovery", () => {
  for (const interval of [3, 54]) {
    const guard = createStartupGuard();
    for (let sec = 0; sec <= 360; sec += 3) {
      assert.equal(guard.shouldRestart(100 + sec / 3, 100 + Math.floor(sec / interval), true, sec * 1000), false);
    }
  }
});

test("a freeze or refused connection needs a new 60s window per attempt", () => {
  for (const height of [100, null]) {
    const guard = createStartupGuard();
    for (let sec = 0; sec <= 360; sec += 3) {
      assert.equal(guard.shouldRestart(100 + sec / 3, height, true, sec * 1000), sec === 60 || sec === 123);
    }
  }
});

test("a split, missing sample, idle node or small lag is not evidence for a restart", () => {
  const guard = createStartupGuard();
  guard.shouldRestart(100, 100, true, 0);
  assert.equal(guard.shouldRestart(120, 100, false, 60_000), false);
  assert.equal(guard.shouldRestart(130, 100, true, 65_000), false);
  assert.equal(guard.shouldRestart(145, undefined, true, 130_000), false);
  assert.equal(guard.shouldRestart(150, 100, true, 135_000), false);
  assert.equal(guard.shouldRestart(150, 100, true, 200_000), false);
  assert.equal(guard.shouldRestart(159, 100, true, 205_000), false);
  assert.equal(guard.shouldRestart(160, 162, true, 210_000), false);
  assert.equal(guard.shouldRestart(170, 162, true, 270_000), false);
});

for (const stalls of [1, 3]) {
  test(`initial readiness with ${stalls} indexer stall(s) rechecks the chain before funding`, async (t) => {
    t.mock.method(console, "log", () => {});
    let ms = 0, topups = 0;
    const attempts = [];
    const node = () => 31 + Math.floor(ms / 3000);
    const ready = waitDevnetReady({
      apiUrl: "http://localhost:8080/api/v1/", expectedEpoch: 60,
      now: () => ms, wait: async (delay) => { ms += delay; },
      request: async (url) => {
        if (url.endsWith("/tip")) return Response.json({ tips: [{ nodeName: "node-1", blockNumber: node() }] });
        if (url.endsWith("/devnet")) return Response.json({ epochLength: 60 });
        if (url.endsWith("/latest")) {
          return Response.json({ height: attempts.length < stalls ? 7 + attempts.length : node() });
        }
        if (url.endsWith("/topup")) topups++;
        return new Response();
      },
      restart: async ({ startupHeight }) => { attempts.push([ms, startupHeight]); ms += 9000; },
    });
    if (stalls === 1) {
      await ready;
      assert.deepEqual(attempts, [[60_000, 7]]);
      assert.equal(topups, 1);
    } else {
      await assert.rejects(ready, /timed out waiting for the devnet node and indexer/);
      assert.deepEqual(attempts, [[60_000, 7], [129_000, 8]]);
      assert.equal(topups, 0);
      assert.equal(ms, 195_000);
    }
  });
}

test("initial readiness never restarts for an invalid sample, wrong epoch length or external indexer", async () => {
  for (const mode of ["malformed", "wrong epoch", "external"]) {
    let ms = 0, restarts = 0;
    const ready = waitDevnetReady({
      apiUrl: mode === "external" ? "https://example.invalid/" : "http://localhost:8080/api/v1/", expectedEpoch: 60,
      now: () => ms, wait: async (delay) => { ms += delay; }, restart: async () => { restarts++; },
      request: async (url) => {
        if (url.endsWith("/tip")) return Response.json({ tips: [{ nodeName: "node-1", blockNumber: 31 + ms / 3000 }] });
        if (url.endsWith("/devnet")) return Response.json({ epochLength: mode === "wrong epoch" ? 30 : 60 });
        return Response.json({ height: mode === "malformed" ? null : 7 });
      },
    });
    await assert.rejects(ready, /timed out waiting for the devnet node and indexer/);
    assert.equal(restarts, 0);
    assert.equal(ms, 150_000);
  }
});

test("only the startup verifier restarts and it rechecks all tips once after a late success", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const producers = ["A", "B", "C", "D"].map(ticker => ({ ticker, poolHash: ticker, poolId: ticker }));
  for (const phase of [undefined, "--startup"]) {
    let ms = 0, restarts = 0, finalTips = 0;
    const result = await verifyChain({
      meta: { producers }, apiUrl: "http://localhost:8080/api/v1", timeoutSec: 61, phase,
      now: () => ms, wait: async (delay) => { ms += delay; },
      tip: () => {
        if (restarts) finalTips++;
        return { block: 10 + Math.floor(ms / 3000) };
      },
      request: async (url) => {
        if (url.endsWith("/latest")) return Response.json({ height: restarts ? 33 : 5, epoch: 3 });
        const h = Number(url.split("/").at(-1));
        return Response.json({ slot_leader: producers[h % 4].ticker, epoch: h <= 4 ? 1 : 2 });
      },
      restart: async () => { restarts++; ms += 10_000; }, // 60s + 10s exceeds the deadline.
    });
    assert.equal(result, Boolean(phase));
    assert.equal(restarts, phase ? 1 : 0);
    assert.equal(finalTips, phase ? 5 : 0);
  }
});

for (const stalls of [1, 2, 3]) {
  test(`startup with ${stalls} indexer stall(s) respects the two-attempt limit`, async (t) => {
    t.mock.method(console, "log", () => {});
    const errors = [];
    t.mock.method(console, "error", (message) => errors.push(message));
    const producers = ["A", "B", "C", "D"].map(ticker => ({ ticker, poolHash: ticker, poolId: ticker }));
    const attempts = [];
    let ms = 0, frozen = 5;
    const node = () => 10 + Math.floor(ms / 3000);
    const result = await verifyChain({
      meta: { producers }, apiUrl: "http://localhost:8080/api/v1", timeoutSec: 360, phase: "--startup",
      now: () => ms, wait: async (delay) => { ms += delay; }, tip: () => ({ block: node() }),
      request: async (url) => {
        // Each restart catches up, but a new stall can precede the second completed epoch.
        if (url.endsWith("/latest")) return Response.json({ height: frozen, epoch: attempts.length === stalls ? 3 : 2 });
        const h = Number(url.split("/").at(-1));
        return Response.json({ slot_leader: producers[h % 4].ticker, epoch: h <= 4 ? 1 : 2 });
      },
      restart: async ({ startupHeight }) => {
        assert.equal(startupHeight, frozen);
        attempts.push(ms);
        ms += 9000;
        frozen = node();
      },
    });
    assert.deepEqual(attempts, stalls === 1 ? [60_000] : [60_000, 129_000]);
    assert.equal(result, stalls <= 2);
    if (stalls === 3) {
      assert.equal(ms, 360_000);
      assert.match(errors[0], /failed after 360s: .*indexerLag=.*Indexer restarts attempted: 2\./);
    } else assert.deepEqual(errors, []);
  });
}

test("startup failure mentions restarts only when attempted", async (t) => {
  t.mock.method(console, "log", () => {});
  let error;
  t.mock.method(console, "error", (message) => { error = message; });
  const producers = ["A", "B", "C", "D"].map(ticker => ({ ticker, poolHash: ticker, poolId: ticker }));
  for (const timeoutSec of [30, 90]) {
    let ms = 0;
    assert.equal(await verifyChain({
      meta: { producers }, apiUrl: "http://localhost:8080/api/v1", phase: "--startup", timeoutSec,
      now: () => ms, wait: async (delay) => { ms += delay; }, tip: () => ({ block: 10 + ms / 3000 }),
      request: async () => Response.json({ height: 0, epoch: 0 }), restart: async () => {},
    }), false);
    if (timeoutSec === 30) assert.doesNotMatch(error, /restart/i);
    else assert.match(error, /Indexer restarts attempted: 1\.$/);
  }
});

test("one invalid producer height prevents success even with every pool forging", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const producers = ["A", "B", "C", "D"].map(ticker => ({ ticker, poolHash: ticker, poolId: ticker, socketPath: ticker }));
  for (const height of [-1, "10", 10.5, 10]) {
    let ms = 0;
    const result = await verifyChain({
      meta: { producers }, apiUrl: "http://localhost:8080/api/v1", phase: "--startup", timeoutSec: 3,
      now: () => ms, wait: async (delay) => { ms += delay; },
      tip: (_, socket) => ({ block: socket === "D" ? height : 10 }),
      request: async (url) => {
        if (url.endsWith("/latest")) return Response.json({ height: 10, epoch: 3 });
        const h = Number(url.split("/").at(-1));
        return Response.json({ slot_leader: producers[h % 4].ticker, epoch: h <= 4 ? 1 : 2 });
      },
    });
    assert.equal(result, height === 10);
  }
});

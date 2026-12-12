import assert from "node:assert/strict";
import { test } from "node:test";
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

test("60s stuck or refused with advancing nodes triggers one attempt, never two", () => {
  for (const height of [100, null]) {
    const guard = createStartupGuard();
    for (let sec = 0; sec <= 360; sec += 3) {
      assert.equal(guard.shouldRestart(100 + sec / 3, height, true, sec * 1000), sec === 60);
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

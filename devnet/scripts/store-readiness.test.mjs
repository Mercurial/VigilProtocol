import assert from "node:assert/strict";
import { test } from "node:test";
import { storeHasCaughtUp } from "./store-readiness.mjs";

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

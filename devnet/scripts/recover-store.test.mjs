import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { recoverStore } from "./recover-store.mjs";

async function fixture(t, { state = "stalled", stopped = true, blocks = [20, 28] } = {}) {
  let time = 0;
  const actions = [];
  const server = createServer((req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({ indexer: { state, storeBlock: 10 } }));
    if (req.url.endsWith("/devnet/tip")) {
      return res.end(JSON.stringify({ tips: [{ nodeName: "node-1", blockNumber: 30 }] }));
    }
    if (req.url === "/api/v1/blocks/latest") {
      if (actions.length === 1 && stopped) return req.socket.destroy();
      const height = actions.length === 2 ? (blocks.length > 1 ? blocks.shift() : blocks[0]) : 10;
      return res.end(JSON.stringify({ height }));
    }
    actions.push(`${req.method} ${req.url}`);
    res.end("OK");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const run = () => recoverStore({
    request: (url, init) => fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, init),
    now: () => time, wait: () => { time += 30_000; }, log: () => {},
  });
  return { actions, run };
}

test("restarts just the Store and observes progress near the node tip", async (t) => {
  const { actions, run } = await fixture(t);
  await run();
  assert.deepEqual(actions, ["POST /local-cluster/api/admin/yaci-store/stop", "POST /local-cluster/api/admin/yaci-store/start"]);
});

test("does not stop a healthy or starting devnet", async (t) => {
  for (const state of ["starting", "ok"]) {
    const { actions, run } = await fixture(t, { state });
    await assert.rejects(run);
    assert.deepEqual(actions, []);
  }
});

test("a 200 stop with the old listener still up must not start another Store", async (t) => {
  const { actions, run } = await fixture(t, { stopped: false });
  await assert.rejects(run, /verify that the Store stopped/);
  assert.equal(actions.length, 1);
});

test("a 200 start without movement or catch-up times out", async (t) => {
  for (const blocks of [[30], [12, 16]]) {
    const { run } = await fixture(t, { blocks, state: "unreachable" });
    await assert.rejects(run, /within 90 seconds/);
  }
});

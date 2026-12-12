import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recoverStore } from "./recover-store.mjs";

async function fixture(t, { state = "stalled", stop = "close", blocks = [20, 28] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vigil-recovery-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = 0;
  const actions = [];
  const store = createServer((req, res) => {
    if (actions.length === 1 && stop === "reset") return req.socket.destroy();
    const height = actions.length === 2 ? (blocks.length > 1 ? blocks.shift() : blocks[0]) : 10;
    res.end(JSON.stringify({ height }));
  });
  await new Promise((resolve) => store.listen(0, "127.0.0.1", resolve));
  const port = store.address().port;
  t.after(() => store.close());
  const server = createServer((req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({ indexer: { state, storeBlock: 10 } }));
    if (req.url.endsWith("/devnet/tip")) {
      return res.end(JSON.stringify({ tips: [{ nodeName: "node-1", blockNumber: 30 }] }));
    }
    actions.push(`${req.method} ${req.url}`);
    if (stop === "close") {
      if (req.url.endsWith("/stop")) return store.close(() => res.end("OK"));
      if (req.url.endsWith("/start")) return store.listen(port, "127.0.0.1", () => res.end("OK"));
    }
    res.end("OK");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const lock = join(dir, "lock");
  const run = () => recoverStore({
    lock,
    request: (url, init) => {
      const { pathname } = new URL(url);
      const target = pathname === "/api/v1/blocks/latest" ? port : server.address().port;
      return fetch(`http://127.0.0.1:${target}${pathname}`, init);
    },
    now: () => time, wait: () => { time += 30_000; }, log: () => {},
  });
  return { actions, run, lock };
}

test("overlapping recoveries issue just one stop/start pair across a real listener restart", async (t) => {
  const { actions, run } = await fixture(t);
  await Promise.all([run(), assert.rejects(run, /already running/)]);
  assert.deepEqual(actions, ["POST /local-cluster/api/admin/yaci-store/stop", "POST /local-cluster/api/admin/yaci-store/start"]);
});

// Hold a real cross-process lock without making any HTTP requests.
async function owner(t, lock) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { recoverStore } from "${new URL("./recover-store.mjs", import.meta.url)}";
    await recoverStore({ lock: process.argv[1], request() {
      process.send("locked");
      return new Promise(resolve => setTimeout(resolve, 10_000));
    }});
  `, lock], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => { if (!child.killed) child.kill("SIGKILL"); });
  await once(child, "message");
  return (signal) => {
    const exit = once(child, "exit");
    child.kill(signal);
    return exit;
  };
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  test(`a live owner excludes another process and releases on ${signal}`, async (t) => {
    const { run, actions, lock } = await fixture(t);
    const stop = await owner(t, lock);
    await assert.rejects(run, /already running/);
    assert.deepEqual(actions, []);
    await stop(signal);
    assert.equal(existsSync(lock), false);
  });
}

test("only one waiter takes over a dead PID after an abrupt exit", async (t) => {
  const { run, actions, lock } = await fixture(t);
  const stop = await owner(t, lock);
  await stop("SIGKILL");
  assert.equal(existsSync(lock), true);
  await Promise.all([run(), assert.rejects(run, /already running/)]);
  assert.equal(actions.length, 2);
  assert.equal(existsSync(lock), false);
});

test("does not stop a healthy or starting devnet", async (t) => {
  for (const state of ["starting", "ok"]) {
    const { actions, run } = await fixture(t, { state });
    await assert.rejects(run);
    assert.deepEqual(actions, []);
  }
});

test("a 200 stop with the old listener still up must not start another Store", async (t) => {
  for (const stop of ["keep", "reset"]) {
    const { actions, run } = await fixture(t, { stop });
    await assert.rejects(run, /verify that the Store stopped/);
    assert.equal(actions.length, 1);
  }
});

test("a 200 start without movement or catch-up times out", async (t) => {
  for (const blocks of [[30], [12, 16]]) {
    const { run } = await fixture(t, { blocks, state: "unreachable" });
    await assert.rejects(run, /within 90 seconds/);
  }
});

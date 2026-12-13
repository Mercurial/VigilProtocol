import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { recoverStore, recoveryLock } from "./recover-store.mjs";
import { createStartupGuard } from "./store-readiness.mjs";

test("both devnet helpers execute from a symlinked scripts directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vigil-symlink-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scripts = join(dir, "scripts");
  symlinkSync(import.meta.dirname, scripts, "dir");
  for (const file of ["producers-helper.mjs", "recover-store.mjs"]) {
    // An invalid invocation must exit before touching the live stack.
    const result = spawnSync(process.execPath, [join(scripts, file), "unknown"], { encoding: "utf8" });
    assert.equal(result.status, 2, `${file}: ${result.stderr}`);
    assert.match(result.stderr, /Unknown producers-helper command|Usage: just devnet-recover-store/);
  }
});

async function fixture(t, { state = "stalled", stop = "close", blocks = [20, 28], tip = 10, node = 30, onStart } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "vigil-recovery-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let time = 0;
  const actions = [];
  const store = createServer((req, res) => {
    if (actions.length === 1 && stop === "reset") return req.socket.destroy();
    const height = actions.length >= 2 ? (blocks.length > 1 ? blocks.shift() : blocks[0]) : tip;
    res.end(JSON.stringify({ height }));
  });
  await new Promise((resolve) => store.listen(0, "127.0.0.1", resolve));
  const port = store.address().port;
  t.after(() => store.close());
  const server = createServer((req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({ indexer: { state, storeBlock: 10 } }));
    if (req.url.endsWith("/devnet/tip")) {
      return res.end(JSON.stringify({ tips: [{ nodeName: "node-1", blockNumber: node }] }));
    }
    actions.push(`${req.method} ${req.url}`);
    if (stop === "close") {
      if (req.url.endsWith("/stop")) return store.close(() => res.end("OK"));
      if (req.url.endsWith("/start")) return store.listen(port, "127.0.0.1", () => onStart ? onStart(res) : res.end("OK"));
    }
    res.end("OK");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  // Suffix the real lock path so tests never interfere with a running devnet.
  const suffix = `.${basename(dir)}`;
  const lock = recoveryLock + suffix;
  t.after(() => rmSync(lock, { recursive: true, force: true }));
  const run = (startupHeight, startupDeadline) => recoverStore({
    lock, startupHeight, startupDeadline,
    request: (url, init) => {
      const { pathname } = new URL(url);
      const target = pathname === "/api/v1/blocks/latest" ? port : server.address().port;
      return fetch(`http://127.0.0.1:${target}${pathname}`, init);
    },
    now: () => time, wait: () => { time += 30_000; }, log: () => {},
  });
  return { actions, run, lock, suffix, store, storePort: port, adminPort: server.address().port,
    moveNodeTo(height) { node = height; },
  };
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

// No real devnet ports: both child processes use the fixture's HTTP servers.
function childRecovery(t, { suffix, storePort, adminPort }, tmp) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { recoverStore, recoveryLock } from "${new URL("./recover-store.mjs", import.meta.url)}";
    await recoverStore({
      lock: recoveryLock + process.argv[1],
      log(message) { if (message.startsWith("Finishing")) process.send(message); },
      request(url, init) {
        const { pathname } = new URL(url);
        const port = pathname === "/api/v1/blocks/latest" ? ${storePort} : ${adminPort};
        return fetch("http://127.0.0.1:" + port + pathname, init);
      },
    }).catch(err => { process.send(err.message); process.exitCode = 1; });
  `, suffix], { env: { TMPDIR: tmp }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => { if (child.exitCode === null && !child.killed) child.kill("SIGKILL"); });
  return child;
}

test("SIGINT defers until start settles; a retry from another TMPDIR cannot restart", { timeout: 5000 }, async (t) => {
  const start = Promise.withResolvers();
  const f = await fixture(t, { onStart: start.resolve });
  const child = childRecovery(t, f, "/tmp/one");
  const exit = once(child, "exit");
  const reply = await start.promise;
  const notice = once(child, "message");
  child.kill("SIGINT");
  assert.match((await notice)[0], /Finishing/);
  const retry = childRecovery(t, f, "/tmp/two");
  const retryExit = once(retry, "exit");
  assert.match((await once(retry, "message"))[0], /already running/);
  assert.equal((await retryExit)[0], 1);
  reply.end("OK");
  assert.equal((await exit)[0], 130);
  assert.deepEqual(f.actions, ["POST /local-cluster/api/admin/yaci-store/stop", "POST /local-cluster/api/admin/yaci-store/start"]);
  assert.equal(existsSync(f.lock), false);
});

test("a failed start after stop exits with the reason and manual recovery guidance", async (t) => {
  const f = await fixture(t, { onStart: (res) => res.writeHead(500).end() });
  const child = childRecovery(t, f, "/tmp/one");
  const exit = once(child, "exit");
  const [reason] = await once(child, "message");
  assert.match(reason, /Could not start the indexer \(HTTP 500\).*Leave just dev running.*retry just devnet-recover-store/);
  assert.equal((await exit)[0], 1);
  assert.deepEqual(f.actions, ["POST /local-cluster/api/admin/yaci-store/stop", "POST /local-cluster/api/admin/yaci-store/start"]);
});

for (const failure of ["SIGKILL", "lost response"]) {
  test(`a ${failure} during start prevents immediate takeover`, { timeout: 5000 }, async (t) => {
    const start = Promise.withResolvers();
    const f = await fixture(t, { onStart: start.resolve });
    const child = childRecovery(t, f, "/tmp/one");
    const exit = once(child, "exit");
    const reply = await start.promise;
    if (failure === "SIGKILL") child.kill("SIGKILL");
    else reply.destroy();
    await exit;
    await assert.rejects(f.run, /Try again in \d+ seconds/);
    const [marker] = readdirSync(f.lock);
    renameSync(join(f.lock, marker), join(f.lock, marker.split(".")[0] + ".0"));
    await assert.rejects(f.run, { message: "The indexer has moved or caught up. Nothing restarted." }); // Expired marker: fresh preflight sees progress.
    assert.equal(f.actions.length, 2);
  });
}

test("a confirmed refusal allows recovery of an already stopped Store", async (t) => {
  const { actions, run, store } = await fixture(t, { state: "unreachable" });
  await new Promise(resolve => store.close(resolve));
  await run();
  assert.equal(actions.length, 2);
});

test("an unreadable current tip is not a confirmed outage", async (t) => {
  const { actions, run } = await fixture(t, { tip: "malformed", node: 10 });
  await assert.rejects(run, {
    message: "Cannot verify the indexer tip. Nothing restarted. If the warning stays, restart just dev.",
  });
  assert.deepEqual(actions, []);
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
    await assert.rejects(run, /verify that the indexer stopped/);
    assert.equal(actions.length, 1);
  }
});

test("a 200 start without movement or catch-up times out", async (t) => {
  for (const blocks of [[30], [12, 16]]) {
    const { run } = await fixture(t, { blocks, state: "unreachable" });
    await assert.rejects(run, /within 90 seconds.*The indexer may still be down/);
  }
});

test("startup can recover before the service exists, but rechecks the local tip before stopping", async (t) => {
  const f = await fixture(t, { state: "starting" });
  await assert.rejects(f.run(9), { message: "The indexer has moved or caught up. Nothing restarted." });
  assert.deepEqual(f.actions, []);
  await f.run(10);
  assert.equal(f.actions.length, 2);
});

test("early recovery limits the catch-up wait to the remaining startup budget", async (t) => {
  const { run } = await fixture(t, { blocks: [10] });
  await assert.rejects(run(10, 15_000), /within 15 seconds/);
});

test("a clean startup recovery leaves no cooldown on the next guarded restart", async (t) => {
  const f = await fixture(t, { state: "starting", blocks: [20, 28, 28, 40, 49] });
  await f.run(10);
  assert.equal(existsSync(f.lock), false);
  f.moveNodeTo(50);
  await f.run(28);
  assert.equal(existsSync(f.lock), false);
  assert.deepEqual(f.actions.map(action => action.split("/").pop()), ["stop", "start", "stop", "start"]);
});

test("a verification timeout releases the lock for one fresh startup attempt, not a loop", async (t) => {
  const guard = createStartupGuard();
  const f = await fixture(t, { state: "starting", blocks: [10] });
  for (let sec = 0; sec <= 360; sec += 3) {
    if (guard.shouldRestart(10 + sec, 10, true, sec * 1000)) {
      await assert.rejects(f.run(10), /within 90 seconds/);
    }
  }
  assert.equal(guard.attempts, 2);
  assert.equal(f.actions.length, 4);
  assert.equal(existsSync(f.lock), false);
});

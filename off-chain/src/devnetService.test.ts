import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MeshWallet, serializePoolId } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createBlockSyncer,
  createIndexerMonitor,
  DEVNET_ROLLBACK_WINDOW_BLOCKS,
  startDevnetService,
} from "./devnetService.js";
import { encodeOpenMetadata } from "./metadata.js";
import {
  DEFAULT_DEVNET_SEED,
  DEVNET_COOLDOWN_EPOCHS,
  DEVNET_POOL_NAMES,
  type DevnetPoolRecord,
  type DevnetPublicConfig,
  PoolSimulator,
  PRODUCING_POOL_TICKERS,
  seededSimulatedPoolParams,
  SIMULATED_POOL_TICKERS,
} from "./simulator.js";

function makePools(): DevnetPoolRecord[] {
  const margins: Record<string, number> = { NORTH: 0.01, TIDE: 0.03, REEF: 0.08, GULL: 0.2 };
  return [...PRODUCING_POOL_TICKERS, ...SIMULATED_POOL_TICKERS].map((ticker, idx) => {
    const hash = `${(idx + 1).toString(16).padStart(2, "0")}${"aa".repeat(27)}`;
    const producing = ticker in margins;
    const p = producing
      ? { margin: margins[ticker]!, fixedCost: 170_000_000n, pledge: 10_000_000_000n }
      : seededSimulatedPoolParams(ticker, DEFAULT_DEVNET_SEED);
    return {
      id: serializePoolId(hash),
      hash,
      ticker,
      name: DEVNET_POOL_NAMES[ticker] ?? ticker,
      producing,
      margin: p.margin,
      fixedCost: p.fixedCost.toString(),
      pledge: p.pledge.toString(),
    };
  });
}

function requestSignal() {
  let notify!: () => void;
  const received = new Promise<void>((resolve) => { notify = resolve; });
  return { received, notify };
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
  return `http://127.0.0.1:${addr.port}`;
}

describe("devnet indexer health", () => {
  function setup(chainVerified = false, monitorNode = true) {
    let ms = 0;
    const log = vi.fn();
    const monitor = createIndexerMonitor(() => ms, log, chainVerified, monitorNode);
    function sample(seconds: number, store: number | null, node: number | null, hash?: string) {
      ms = seconds * 1000;
      monitor.store(store, hash);
      if (monitorNode) monitor.node(node);
      return monitor.status();
    }
    return { sample, log };
  }

  it.each([
    { verified: true, monitored: true }, { verified: false, monitored: true },
    { verified: true, monitored: false }, { verified: false, monitored: false },
  ])("exits each indexer state (verified=$verified, node checks=$monitored)", ({ verified, monitored }) => {
    const { sample } = setup(verified, monitored);
    const recovering = monitored ? "catchingUp" : "ok";
    const stalled = monitored ? "stalled" : "ok";
    const steps: [number, number | null, number, string][] = [
      // Seconds, Store, node-1, expected state. An unmonitored service never sees node-1.
      [0, null, 99, "starting"], [1, 99, 99, verified ? "ok" : "starting"], [5, 100, 100, "ok"],
      [10, null, 100, "ok"], [25, null, 115, "unreachable"],
      [30, 100, 115, recovering], [35, 110, 130, recovering], [40, 122, 145, recovering],
      [50, 145, 146, "ok"], [60, 145, 160, recovering], [140, 145, 180, stalled],
      [145, null, 180, stalled], [160, null, 185, "unreachable"], [165, 145, 188, stalled],
      [170, 152, 190, recovering], [175, 190, 192, "ok"],
    ];
    for (const [seconds, store, node, expected] of steps) {
      const status = sample(seconds, store, node);
      expect(status.state, `at ${seconds}s`).toBe(expected);
      if (monitored && store !== null && node - store >= 10) expect(status.state).not.toBe("ok");
      if (!monitored) expect(status.nodeBlock).toBeNull();
    }
  });

  it("uses a fresh node-first sample even after a failed poll or a one-block rollback", () => {
    let ms = 0;
    const monitor = createIndexerMonitor(() => ms, vi.fn(), true);
    monitor.store(100);
    monitor.node(100);
    ms = 20_000;
    monitor.store(100);
    ms = 25_000;
    monitor.store(null);
    ms = 30_000;
    monitor.node(115);
    ms = 30_100;
    monitor.store(100);
    expect(monitor.status().state).toBe("catchingUp");
    ms = 35_100;
    monitor.store(101);
    expect(monitor.status().state).toBe("catchingUp");
    monitor.node(101);
    monitor.store(100);
    monitor.node(109);
    expect(monitor.status().state).toBe("ok");
    ms += 100;
    monitor.store(99);
    expect(monitor.status().state).toBe("catchingUp");
  });

  it.each(["node", "store"])("latches fresh lag through brief failed reads with %s first", (first) => {
    let ms = 0;
    const log = vi.fn();
    const monitor = createIndexerMonitor(() => ms, log, true);
    monitor.node(100);
    for (ms of [0, 5_000, 10_000, 15_000, 20_000, 25_000]) monitor.store(100);
    ms = 30_000;
    if (first === "node") monitor.node(115);
    else monitor.store(null);
    ms = 30_100;
    if (first === "node") monitor.store(null);
    else monitor.node(115);
    expect(monitor.status().state).toBe("catchingUp");
    ms = 35_000;
    monitor.store(null);
    for (ms of [40_200, 45_000, 50_000, 55_000, 60_000]) {
      monitor.store(100);
      expect(monitor.status().state).toBe("catchingUp");
    }
    ms = 60_100;
    monitor.node(130);
    expect(monitor.status().state).toBe("catchingUp");
    expect(log).not.toHaveBeenCalled();
  });

  it.each(["node", "store"])("keeps fresh pairs honest with %s first in every launch mode", (first) => {
    for (const verified of [true, false]) for (const monitored of [true, false]) {
      let ms = 0;
      const monitor = createIndexerMonitor(() => ms, vi.fn(), verified, monitored);
      let previous = 0;
      const pair = (seconds: number, store: number | null, node: number) => {
        ms = seconds * 1000;
        if (first === "node") {
          if (monitored) monitor.node(node);
          ms += 100;
          monitor.store(store);
        } else {
          monitor.store(store);
          ms += 100;
          if (monitored) monitor.node(node);
        }
        const { state } = monitor.status();
        if (store !== null) {
          if (monitored && node - store >= 10) expect(state).not.toBe("ok");
          if (store > previous) expect(state).not.toBe("stalled");
          previous = store;
        }
        return state;
      };
      pair(0, 99, 99);
      pair(5, 100, 100);
      pair(20, 100, 100);
      pair(25, null, 105);
      pair(30, 100, 115);
      pair(35, 101, 116);
      pair(40, 100, 110);
      pair(135, 100, 150);
      pair(140, null, 152);
      pair(155, null, 160);
      pair(160, 100, 163);
      pair(165, 110, 165);
      pair(180, 168, 170);
      expect(pair(210, 185, 187)).toBe("ok");
    }
  });

  it("requires Store progress to arm and ignores an idle or unknown node", () => {
    const { sample, log } = setup();
    sample(0, null, 1);
    sample(30, 1, 10);
    expect(sample(150, 1, 40).state).toBe("starting");
    expect(sample(160, 41, 41).state).toBe("ok");
    expect(sample(300, 41, 41).state).toBe("ok");
    expect(sample(320, 41, null).state).toBe("ok");
    expect(log).not.toHaveBeenCalled();
  });

  it("arms on the first valid tip when the launcher has already verified the chain", () => {
    const { sample } = setup(true);
    expect(sample(0, null, 100).state).toBe("starting");
    expect(sample(5, 100, 100).state).toBe("ok");
    expect(sample(95, 100, 145).state).toBe("stalled");
  });

  it("stays in catch-up until a fresh node observation is within three blocks", () => {
    const { sample, log } = setup();
    sample(0, 10, 10);
    sample(5, 11, 11);
    expect(sample(95, 11, 50).state).toBe("stalled");
    expect(sample(100, 12, 51).state).toBe("catchingUp");
    expect(sample(105, 30, null).state).toBe("catchingUp");
    expect(sample(110, 50, 53).state).toBe("ok");
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("requires both 90 seconds and 10 new node blocks, then reports and clears once", () => {
    const { sample, log } = setup();
    sample(0, 2901, 2901);
    sample(5, 2902, 2902);
    expect(sample(94, 2902, 2912).state).toBe("catchingUp");
    expect(sample(95, 2902, 2911).state).toBe("catchingUp");
    expect(sample(96, 2902, 2912)).toEqual({ state: "stalled", storeBlock: 2902, nodeBlock: 2912 });
    sample(130, 2902, 2930);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("just devnet-recover-store"));
    expect(sample(145, 2931, 2931).state).toBe("ok");
    sample(150, 2933, 2934);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("does not infer a stall from node progress during a long historical scan", async () => {
    let ms = 0;
    const log = vi.fn();
    const monitor = createIndexerMonitor(() => ms, log);
    monitor.store(114);
    const syncer = createBlockSyncer({
      indexerBase: "http://fixture.invalid",
      simulator: new PoolSimulator(makePools()),
      onTip: monitor.store,
      fetchImpl: async (url) => {
        if (String(url).endsWith("/latest")) return Response.json({ height: 115 + ms / 1000 });
        monitor.node(115 + ms / 1000);
        ms += 1000;
        return Response.json({});
      },
    });
    await syncer.sync(); // 115 reads, one second each; no further /latest observation.
    expect(ms).toBe(115_000);
    expect(monitor.status().state).toBe("ok");
    await syncer.sync();
    expect(monitor.status().storeBlock).toBe(230);
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps the same stall open across a transport outage until the Store advances", () => {
    const { sample, log } = setup();
    sample(0, 10, 10);
    sample(5, 11, 11);
    expect(sample(120, 11, 35).state).toBe("stalled");
    sample(125, null, 37);
    expect(sample(145, null, 40).state).toBe("unreachable");
    expect(sample(150, 11, null).state).toBe("stalled"); // No fresh node check yet.
    expect(sample(175, 11, 51).state).toBe("stalled");
    expect(log).toHaveBeenCalledTimes(1);
    expect(sample(180, 52, 52).state).toBe("ok");
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("clears an outage on a successful read even if the node and Store are idle", () => {
    const { sample, log } = setup();
    sample(0, 10, 10);
    sample(5, 11, 11);
    sample(10, null, 11);
    expect(sample(25, null, 11).state).toBe("unreachable");
    expect(sample(30, 11, 11).state).toBe("ok");
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining("reachable again"));
  });

  it.each([10, 11])("clears a stall when the fresh tip is near the node after rollback to %i", (height) => {
    const { sample } = setup();
    sample(0, 10, 10);
    sample(5, 11, 11, "old");
    expect(sample(95, 11, 24, "old").state).toBe("stalled");
    expect(sample(100, height, 12, "replacement").state).toBe("ok");
  });

  it("restarts the clock on hash replacement and rollback", () => {
    const { sample, log } = setup();
    sample(0, 10, 10);
    sample(5, 11, 12, "old");
    sample(90, 11, 30, "replacement");
    sample(110, 11, 45, "replacement");
    sample(120, 10, 50);
    expect(sample(190, 10, 80).state).toBe("catchingUp");
    expect(log).not.toHaveBeenCalled();
  });

  it("distinguishes sustained outages from transient failures and retains the last height", () => {
    const { sample, log } = setup();
    sample(0, 10, 10);
    sample(5, 11, 11);
    expect(sample(10, null, 12).state).toBe("ok");
    sample(12, 12, 12);
    sample(15, null, 13);
    expect(sample(30, null, 16)).toEqual({ state: "unreachable", storeBlock: 12, nodeBlock: 16 });
    sample(50, null, 22);
    expect(sample(60, 23, 23).state).toBe("ok");
    expect(log).toHaveBeenCalledTimes(2);
  });
});

describe("devnetService block sync and HTTP headers", () => {
  const cleanup: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanup.length > 0) {
      await cleanup.pop()!();
    }
  });

  it("counts every block height exactly once when syncBlocks overlaps concurrently", async () => {
    const pools = makePools();
    const sim = new PoolSimulator(pools);
    const north = sim.findPool("NORTH")!;
    const tide = sim.findPool("TIDE")!;

    // 29 blocks in epoch 0 (17 NORTH, 12 TIDE).
    const midScan = requestSignal();
    const chain = Array.from({ length: 29 }, (_, idx) => ({
      hash: `block-${(idx + 1).toString(16).padStart(4, "0")}`,
      height: idx + 1,
      epoch: 0,
      epoch_slot: idx * 2,
      slot: idx * 2,
      time: 1_700_000_000 + idx * 2,
      slot_leader: idx < 17 ? north.hash : tide.hash,
    }));
    const fetchesByHeight = new Map<number, number>();

    const fakeIndexer = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/blocks/latest") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            height: chain.length,
            epoch: 1,
            epoch_slot: 2,
            slot: 62,
            time: 1_700_000_062,
          }),
        );
        return;
      }
      const m = /^\/blocks\/(\d+)$/.exec(path);
      if (m) {
        const h = Number(m[1]);
        fetchesByHeight.set(h, (fetchesByHeight.get(h) ?? 0) + 1);
        const block = chain[h - 1];
        if (!block) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (h === 15) midScan.notify();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(block));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const baseUrl = await listen(fakeIndexer);
    cleanup.push(() => new Promise<void>((r) => fakeIndexer.close(() => r())));

    const syncer = createBlockSyncer({ indexerBase: baseUrl, simulator: sim });

    // Fire two overlapping syncs simultaneously, plus a third mid-scan.
    const p1 = syncer.sync();
    const p2 = syncer.sync();
    await midScan.received;
    const p3 = syncer.sync();
    await Promise.all([p1, p2, p3]);

    // Pass 1: every height 1..29 was fetched exactly once across the three overlapping calls.
    expect(fetchesByHeight.size).toBe(29);
    for (let h = 1; h <= 29; h++) {
      expect(fetchesByHeight.get(h), `height ${h} fetched multiple times in one pass`).toBe(1);
    }

    // Pass 2 re-reads only the last k=5 heights (rollback window) and still never double-counts.
    await syncer.sync();
    for (let h = 1; h <= 29 - DEVNET_ROLLBACK_WINDOW_BLOCKS; h++) {
      expect(fetchesByHeight.get(h), `height ${h} should not be re-fetched outside rollback window`).toBe(1);
    }
    for (let h = 29 - DEVNET_ROLLBACK_WINDOW_BLOCKS + 1; h <= 29; h++) {
      expect(fetchesByHeight.get(h), `height ${h} should be re-read once in pass 2`).toBe(2);
    }

    const snap = sim.snapshot(1);
    const northBlocks = snap.find((p) => p.ticker === "NORTH")!.recent.find((r) => r.epoch === 0)!.blocks;
    const tideBlocks = snap.find((p) => p.ticker === "TIDE")!.recent.find((r) => r.epoch === 0)!.blocks;
    expect(northBlocks).toBe(17);
    expect(tideBlocks).toBe(12);
    expect(northBlocks + tideBlocks).toBe(29);
  });

  it("replaces a rolled-back height's pool count between two passes without fetching any height twice in one pass", async () => {
    const pools = makePools();
    const sim = new PoolSimulator(pools);
    const north = sim.findPool("NORTH")!;
    const tide = sim.findPool("TIDE")!;

    // 10 blocks in epoch 0: 6 from NORTH (heights 1..5, 8) and 4 from TIDE (heights 6, 7, 9, 10).
    const chain = Array.from({ length: 10 }, (_, idx) => {
      const h = idx + 1;
      const isNorth = h <= 5 || h === 8;
      return {
        hash: `v1-block-${h}`,
        height: h,
        epoch: 0,
        epoch_slot: idx * 2,
        slot: idx * 2,
        time: 1_700_000_000 + idx * 2,
        slot_leader: isNorth ? north.hash : tide.hash,
      };
    });
    const passFetches = new Map<number, number>();

    const fakeIndexer = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/blocks/latest") {
        const tip = chain[chain.length - 1]!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            hash: tip.hash,
            height: tip.height,
            epoch: 1,
            epoch_slot: 2,
            slot: 62,
            time: 1_700_000_062,
          }),
        );
        return;
      }
      const m = /^\/blocks\/(\d+)$/.exec(path);
      if (m) {
        const h = Number(m[1]);
        passFetches.set(h, (passFetches.get(h) ?? 0) + 1);
        const block = chain[h - 1];
        if (!block) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(block));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const baseUrl = await listen(fakeIndexer);
    cleanup.push(() => new Promise<void>((r) => fakeIndexer.close(() => r())));

    const syncer = createBlockSyncer({ indexerBase: baseUrl, simulator: sim });

    // Pass 1: heights 1..10 (NORTH=6, TIDE=4).
    await syncer.sync();
    expect(sim.metricsFor(north, 1, 5).recent.find((r) => r.epoch === 0)?.blocks).toBe(6);
    expect(sim.metricsFor(tide, 1, 5).recent.find((r) => r.epoch === 0)?.blocks).toBe(4);

    // Rollback replaces height 8 (within last k=5 blocks: 6..10) from NORTH to TIDE with a new block hash.
    chain[7] = { ...chain[7]!, hash: "v2-block-8", slot_leader: tide.hash };
    passFetches.clear();

    // Pass 2: re-reads rollback window 6..10 once each and moves height 8's count from NORTH to TIDE.
    await syncer.sync();
    for (let h = 1; h <= 5; h++) {
      expect(passFetches.get(h)).toBeUndefined();
    }
    for (let h = 6; h <= 10; h++) {
      expect(passFetches.get(h), `height ${h} fetched multiple times in pass 2`).toBe(1);
    }

    const northAfter = sim.metricsFor(north, 1, 5).recent.find((r) => r.epoch === 0)!.blocks;
    const tideAfter = sim.metricsFor(tide, 1, 5).recent.find((r) => r.epoch === 0)!.blocks;
    expect(northAfter).toBe(5);
    expect(tideAfter).toBe(5);
    expect(northAfter + tideAfter).toBe(10);
  });

  it("drops counts above the new tip when a rollback shortens the chain", async () => {
    const pools = makePools();
    const sim = new PoolSimulator(pools);
    const north = sim.findPool("NORTH")!;
    const tide = sim.findPool("TIDE")!;

    // 30 blocks in epoch 0: heights 1..16, 28, 29 from NORTH (18); heights 17..27, 30 from TIDE (12).
    const chain = Array.from({ length: 30 }, (_, idx) => {
      const h = idx + 1;
      const isNorth = h <= 16 || h === 28 || h === 29;
      return {
        hash: `tip-block-${h}`,
        height: h,
        epoch: 0,
        epoch_slot: idx * 2,
        slot: idx * 2,
        time: 1_700_000_000 + idx * 2,
        slot_leader: isNorth ? north.hash : tide.hash,
      };
    });

    const fakeIndexer = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/blocks/latest") {
        const tip = chain[chain.length - 1]!;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            hash: tip.hash,
            height: tip.height,
            epoch: 1,
            epoch_slot: 2,
            slot: 62,
            time: 1_700_000_062,
          }),
        );
        return;
      }
      const m = /^\/blocks\/(\d+)$/.exec(path);
      if (m) {
        const block = chain[Number(m[1]) - 1];
        if (!block) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(block));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const baseUrl = await listen(fakeIndexer);
    cleanup.push(() => new Promise<void>((r) => fakeIndexer.close(() => r())));

    const syncer = createBlockSyncer({ indexerBase: baseUrl, simulator: sim });

    // Pass 1: heights 1..30 (NORTH=18, TIDE=12).
    await syncer.sync();
    expect(sim.metricsFor(north, 1, 5).recent.find((r) => r.epoch === 0)?.blocks).toBe(18);
    expect(sim.metricsFor(tide, 1, 5).recent.find((r) => r.epoch === 0)?.blocks).toBe(12);

    // Rollback shortens the tip from 30 to 27, dropping heights 28 (NORTH), 29 (NORTH), and 30 (TIDE).
    chain.length = 27;

    await syncer.sync();
    const northAfter = sim.metricsFor(north, 1, 5).recent.find((r) => r.epoch === 0)!.blocks;
    const tideAfter = sim.metricsFor(tide, 1, 5).recent.find((r) => r.epoch === 0)!.blocks;
    expect(northAfter).toBe(16);
    expect(tideAfter).toBe(11);
    expect(northAfter + tideAfter).toBe(27);
  });

  it("omits CORS headers on devnet-service responses and exposes cooldownEpochs in /config", async () => {
    const pools = makePools();
    const north = pools.find((p) => p.ticker === "NORTH")!;
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");

    const fakeIndexer = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/blocks/latest") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ height: 1, epoch: 1, epoch_slot: 5, slot: 65, time: 1_700_000_065 }));
        return;
      }
      if (path === "/blocks/1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ height: 1, epoch: 0, slot_leader: north.hash }));
        return;
      }
      if (path === "/genesis") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ slot_length: 1, epoch_length: 60 }));
        return;
      }
      if (path.startsWith("/txs/metadata/labels/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("[]");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const indexerUrl = await listen(fakeIndexer);
    cleanup.push(() => new Promise<void>((r) => fakeIndexer.close(() => r())));

    const runDir = mkdtempSync(join(tmpdir(), "vigil-devnet-svc-"));
    cleanup.push(() => rmSync(runDir, { recursive: true, force: true }));

    const config: DevnetPublicConfig = {
      network: "preprod",
      isDevnet: true,
      epochLengthSec: 60,
      slotLengthSec: 1,
      cooldownEpochs: DEVNET_COOLDOWN_EPOCHS,
      seed: DEFAULT_DEVNET_SEED,
      deployment: {
        seedUtxo: { txHash: "aa".repeat(32), outputIndex: 0 },
        authKeyHash: "bb".repeat(28),
        applyDelay: 0,
        network: "preprod",
        treasury: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
        feeBps: 500,
      },
      settingsPolicy: "cc".repeat(28),
      settingsAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
      operatorKeyHash: "dd".repeat(28),
      groups: { core: [north.hash] },
      pools,
    };
    writeFileSync(join(runDir, "config.json"), JSON.stringify(config));
    writeFileSync(join(runDir, "keys.json"), JSON.stringify({ operatorMnemonic: words }), { mode: 0o600 });

    const svc = await startDevnetService({
      env: {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl: indexerUrl },
      },
      runDir,
      port: 0,
      intervalSec: 300,
    });
    cleanup.push(() => svc.stop());

    const cfgRes = await fetch(`${svc.url}/config`, { headers: { Origin: "https://evil.example" } });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.headers.get("access-control-allow-origin")).toBeNull();
    const cfgBody = (await cfgRes.json()) as { cooldownEpochs?: number };
    expect(cfgBody.cooldownEpochs).toBe(DEVNET_COOLDOWN_EPOCHS);

    const optRes = await fetch(`${svc.url}/topup`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(optRes.status).toBe(404);
    expect(optRes.headers.get("access-control-allow-origin")).toBeNull();

    // GET /pools marks which pools produce; POST /pools/:id/state refuses incidents on non-producing pools.
    const poolsRes = await fetch(`${svc.url}/pools`);
    expect(poolsRes.status).toBe(200);
    const poolsBody = (await poolsRes.json()) as {
      pools: Array<{ id: string; ticker: string; producing: boolean; saturation: number }>;
    };
    expect(poolsBody.pools.filter((p) => p.producing).map((p) => p.ticker)).toEqual([
      "NORTH",
      "TIDE",
      "REEF",
      "GULL",
    ]);
    const kelp = poolsBody.pools.find((p) => p.ticker === "KELP")!;
    expect(kelp.producing).toBe(false);
    expect(kelp.saturation).toBe(0);

    const refuseKelp = await fetch(`${svc.url}/pools/${encodeURIComponent(kelp.id)}/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "stopped" }),
    });
    expect(refuseKelp.status).toBe(400);
    const refuseBody = (await refuseKelp.json()) as { error?: string };
    expect(refuseBody.error).toMatch(/KELP.*does not run a block-producing node/);

    const okNorth = await fetch(`${svc.url}/pools/NORTH/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: "stopped" }),
    });
    expect(okNorth.status).toBe(200);
  });

  it("replaces a stuck operator pass after the stale threshold and recovers after a thrown pass", async () => {
    const pools = makePools();
    const north = pools.find((p) => p.ticker === "NORTH")!;
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const treasury = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
    const toMetadataJson = (value: unknown): unknown => {
      if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString("hex")}`;
      if (typeof value === "bigint") return Number(value);
      if (value instanceof Map) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of value.entries()) out[String(k)] = toMetadataJson(v);
        return out;
      }
      if (Array.isArray(value)) return value.map(toMetadataJson);
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = toMetadataJson(v);
        return out;
      }
      return value;
    };
    const openMetaJson = toMetadataJson(
      encodeOpenMetadata({
        owner: { kind: "key", hash: "11".repeat(28) },
        group: "core",
        treasury,
        feeBps: 500,
      }),
    );

    const firstAccountLookup = requestSignal();
    let failMetadata = false;
    let accountCalls = 0;
    let settingsUtxoCalls = 0;
    const hungResponses: Array<{ end: () => void }> = [];

    const fakeIndexer = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/blocks/latest") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ height: 1, epoch: 8, epoch_slot: 5, slot: 485, time: 1_700_000_485 }));
        return;
      }
      if (path === "/blocks/1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ height: 1, epoch: 7, slot_leader: north.hash }));
        return;
      }
      if (path === "/genesis") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ slot_length: 1, epoch_length: 60 }));
        return;
      }
      if (path.startsWith("/txs/metadata/labels/")) {
        if (failMetadata) {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("metadata failure");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            { tx_hash: "22".repeat(32), json_metadata: openMetaJson, block_height: 1 },
          ]),
        );
        return;
      }
      if (path.startsWith("/accounts/")) {
        accountCalls++;
        if (accountCalls === 1) {
          // Stall the first account lookup indefinitely (reproduces a hung provider read).
          hungResponses.push(res);
          firstAccountLookup.notify();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            active: true,
            active_epoch: 8,
            controlled_amount: "5000000000",
            withdrawable_amount: "0",
            pool_id: north.id,
          }),
        );
        return;
      }
      if (path.startsWith("/addresses/")) {
        settingsUtxoCalls++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("[]");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const indexerUrl = await listen(fakeIndexer);
    cleanup.push(async () => {
      for (const r of hungResponses) r.end();
      await new Promise<void>((r) => fakeIndexer.close(() => r()));
    });

    const runDir = mkdtempSync(join(tmpdir(), "vigil-devnet-op-"));
    cleanup.push(() => rmSync(runDir, { recursive: true, force: true }));

    const config: DevnetPublicConfig = {
      network: "preprod",
      isDevnet: true,
      epochLengthSec: 60,
      slotLengthSec: 1,
      cooldownEpochs: DEVNET_COOLDOWN_EPOCHS,
      seed: DEFAULT_DEVNET_SEED,
      deployment: {
        seedUtxo: { txHash: "aa".repeat(32), outputIndex: 0 },
        authKeyHash: "bb".repeat(28),
        applyDelay: 0,
        network: "preprod",
        treasury,
        feeBps: 500,
      },
      settingsPolicy: "cc".repeat(28),
      settingsAddress: treasury,
      operatorKeyHash: "dd".repeat(28),
      groups: { core: [north.hash] },
      pools,
    };
    writeFileSync(join(runDir, "config.json"), JSON.stringify(config));
    writeFileSync(join(runDir, "keys.json"), JSON.stringify({ operatorMnemonic: words }), { mode: 0o600 });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    cleanup.push(() => {
      errSpy.mockRestore();
      warnSpy.mockRestore();
    });

    const operatorPassStaleMs = 120;
    const svc = await startDevnetService({
      env: {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl: indexerUrl },
      },
      runDir,
      port: 0,
      intervalSec: 300,
      operatorPassStaleMs,
    });
    cleanup.push(() => svc.stop());

    // Control the pass age without faking timers used by the HTTP clients.
    const startedAt = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
    cleanup.push(() => clock.mockRestore());

    // Pass 1 stalls on GET /accounts/...; ticks before the stale threshold skip quietly.
    const stuckPass = svc.runOperatorPass();
    await firstAccountLookup.received;
    clock.mockReturnValue(startedAt + operatorPassStaleMs - 1);
    await svc.runOperatorPass();
    expect(accountCalls).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(0);

    // Once past operatorPassStaleMs, a new tick logs once and runs a replacement pass.
    clock.mockReturnValue(startedAt + operatorPassStaleMs + 1);
    await svc.runOperatorPass();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0])).toMatch(/has not come back after .*starting a new one/);
    expect(accountCalls).toBe(2);
    expect(settingsUtxoCalls).toBeGreaterThan(0);

    // Release the abandoned pass so its late finally cannot leave passStartedAt stuck,
    // then verify a thrown pass logs an error and is followed cleanly by a normal pass.
    for (const r of hungResponses) r.end();
    await stuckPass;

    failMetadata = true;
    errSpy.mockClear();
    await svc.runOperatorPass();
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(String(errSpy.mock.calls[0]?.[0])).toMatch(/\[operator\] pass failed:/);

    failMetadata = false;
    const callsBefore = accountCalls;
    await svc.runOperatorPass();
    expect(accountCalls).toBe(callsBefore + 1);
  });

  it("retries /topup once on a transient faucet 500 and returns 504 with a log on timeout", async () => {
    const pools = makePools();
    const north = pools.find((p) => p.ticker === "NORTH")!;
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const treasury = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

    let mode: "flaky" | "hang" = "flaky";
    let faucetCalls = 0;
    const hungResponses: Array<{ end: () => void }> = [];

    const fakeServer = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/blocks/latest") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ height: 1, epoch: 7, epoch_slot: 5, slot: 425, time: 1_700_000_425 }));
        return;
      }
      if (path === "/blocks/1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ height: 1, epoch: 6, slot_leader: north.hash }));
        return;
      }
      if (path === "/genesis") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ slot_length: 1, epoch_length: 60 }));
        return;
      }
      if (path.startsWith("/txs/metadata/labels/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("[]");
        return;
      }
      if (path === "/local-cluster/api/addresses/topup" && req.method === "POST") {
        faucetCalls++;
        if (mode === "flaky" && faucetCalls === 1) {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("transient faucet error");
          return;
        }
        if (mode === "hang") {
          hungResponses.push(res);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const baseUrl = await listen(fakeServer);
    cleanup.push(async () => {
      for (const r of hungResponses) r.end();
      await new Promise<void>((r) => fakeServer.close(() => r()));
    });

    const runDir = mkdtempSync(join(tmpdir(), "vigil-devnet-topup-"));
    cleanup.push(() => rmSync(runDir, { recursive: true, force: true }));

    const config: DevnetPublicConfig = {
      network: "preprod",
      isDevnet: true,
      epochLengthSec: 60,
      slotLengthSec: 1,
      cooldownEpochs: DEVNET_COOLDOWN_EPOCHS,
      seed: DEFAULT_DEVNET_SEED,
      deployment: {
        seedUtxo: { txHash: "aa".repeat(32), outputIndex: 0 },
        authKeyHash: "bb".repeat(28),
        applyDelay: 0,
        network: "preprod",
        treasury,
        feeBps: 500,
      },
      settingsPolicy: "cc".repeat(28),
      settingsAddress: treasury,
      operatorKeyHash: "dd".repeat(28),
      groups: { core: [north.hash] },
      pools,
    };
    writeFileSync(join(runDir, "config.json"), JSON.stringify(config));
    writeFileSync(join(runDir, "keys.json"), JSON.stringify({ operatorMnemonic: words }), { mode: 0o600 });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    cleanup.push(() => errSpy.mockRestore());

    const svc = await startDevnetService({
      env: {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: baseUrl, adminUrl: baseUrl },
      },
      runDir,
      port: 0,
      intervalSec: 300,
      topupTimeoutMs: 150,
    });
    cleanup.push(() => svc.stop());

    // First faucet call returns 500; /topup retries once and succeeds.
    const okRes = await fetch(`${svc.url}/topup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: treasury, ada: 10_000 }),
    });
    expect(okRes.status).toBe(200);
    expect(faucetCalls).toBe(2);

    // Hung faucet call times out as HTTP 504 and logs once to stderr.
    mode = "hang";
    const timeoutRes = await fetch(`${svc.url}/topup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: treasury, ada: 10_000 }),
    });
    expect(timeoutRes.status).toBe(504);
    expect(errSpy).toHaveBeenCalled();
    expect(String(errSpy.mock.calls.at(-1)?.[0])).toMatch(/\[devnet\] topup failed.*HTTP 504/);
  });
});

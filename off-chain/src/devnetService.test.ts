import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MeshWallet, serializePoolId } from "@meshsdk/core";
import { afterEach, describe, expect, it } from "vitest";

import {
  createBlockSyncer,
  DEVNET_ROLLBACK_WINDOW_BLOCKS,
  startDevnetService,
} from "./devnetService.js";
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

    // 29 blocks in epoch 0 (17 NORTH, 12 TIDE), with a short delay per block response
    // so concurrent sync calls interleave on the exact same heights if unguarded.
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
        setTimeout(() => {
          if (!block) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(block));
        }, 3);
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
    await new Promise((r) => setTimeout(r, 15));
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
  });
});

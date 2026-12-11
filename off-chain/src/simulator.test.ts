import { serializePoolId } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { createPoolSource } from "./node.js";
import { decideRebalance, DEFAULT_OPTIMIZER_THRESHOLDS, scorePool } from "./optimizer.js";
import { simulatorPoolSource } from "./pools.js";
import {
  DEFAULT_DEVNET_SEED,
  DEVNET_GROUP_TICKERS,
  DEVNET_POOL_NAMES,
  type DevnetPoolRecord,
  PoolSimulator,
  PRODUCING_POOL_TICKERS,
  seededSimulatedPoolParams,
  SIMULATED_POOL_TICKERS,
} from "./simulator.js";

function makeDevnetPools(seed = DEFAULT_DEVNET_SEED): DevnetPoolRecord[] {
  const producingMargins: Record<string, number> = {
    NORTH: 0.01,
    TIDE: 0.03,
    REEF: 0.08,
    GULL: 0.2,
  };
  const allTickers = [...PRODUCING_POOL_TICKERS, ...SIMULATED_POOL_TICKERS];
  return allTickers.map((ticker, idx) => {
    const hash = `${(idx + 1).toString(16).padStart(2, "0")}${"aa".repeat(27)}`;
    const producing = ticker in producingMargins;
    const params = producing
      ? { margin: producingMargins[ticker]!, fixedCost: 170_000_000n, pledge: 10_000_000_000n }
      : seededSimulatedPoolParams(ticker, seed);
    return {
      id: serializePoolId(hash),
      hash,
      ticker,
      name: DEVNET_POOL_NAMES[ticker] ?? ticker,
      producing,
      margin: params.margin,
      fixedCost: params.fixedCost.toString(),
      pledge: params.pledge.toString(),
    };
  });
}

describe("PoolSimulator", () => {
  it("generates identical pools and epoch drift for the same seed, and differs across seeds", () => {
    const poolsA = makeDevnetPools("seed-one");
    const poolsB = makeDevnetPools("seed-one");
    const poolsC = makeDevnetPools("seed-two");

    const simA = new PoolSimulator(poolsA, "seed-one");
    const simB = new PoolSimulator(poolsB, "seed-one");
    const simC = new PoolSimulator(poolsC, "seed-two");

    expect(simA.snapshot(12)).toEqual(simB.snapshot(12));
    expect(simA.snapshot(12)).not.toEqual(simC.snapshot(12));
    expect(simA.snapshot(12)).toHaveLength(32);
  });

  it("keeps lead simulated pool first, then producing pools in margin order, then others across epochs", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);

    for (const epoch of [6, 10, 25, 60]) {
      const snap = sim.snapshot(epoch);
      const byTicker = new Map(snap.map((p) => [p.ticker, PoolSimulator.toPoolMetrics(p)]));

      for (const [group, tickers] of Object.entries(DEVNET_GROUP_TICKERS)) {
        const lead = tickers[0]!;
        const groupProducing = tickers.filter((t) =>
          (PRODUCING_POOL_TICKERS as readonly string[]).includes(t),
        );
        const others = tickers.filter(
          (t) => t !== lead && !groupProducing.includes(t),
        );

        const leadScore = scorePool(byTicker.get(lead)!);
        const prodScores = groupProducing.map((t) => scorePool(byTicker.get(t)!));
        const otherScores = others.map((t) => scorePool(byTicker.get(t)!));

        expect(groupProducing.length, `${group} must have at least 2 producing pools`).toBeGreaterThanOrEqual(2);
        // Lead simulated pool beats every producing pool.
        for (const ps of prodScores) expect(leadScore).toBeGreaterThan(ps);
        // Producing pools are strictly ordered (NORTH > TIDE > REEF > GULL).
        for (let i = 0; i < prodScores.length - 1; i++) {
          expect(prodScores[i]!).toBeGreaterThan(prodScores[i + 1]!);
        }
        // Every producing pool beats every non-lead simulated pool.
        const minProd = Math.min(...prodScores);
        for (const os of otherScores) expect(minProd).toBeGreaterThan(os);
      }

      // Healthy pools stay within 5%..85% saturation.
      for (const p of snap) {
        expect(p.saturation).toBeGreaterThanOrEqual(0.05);
        expect(p.saturation).toBeLessThanOrEqual(0.85);
      }
    }
  });

  it("maps stopped, retiring, and saturated states so the optimizer moves to NORTH, then TIDE", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);
    const coreTickers = DEVNET_GROUP_TICKERS.core!;
    const idOf = (ticker: string) => sim.findPool(ticker)!.id;

    const coreMetrics = (epoch: number) =>
      sim
        .snapshot(epoch)
        .filter((p) => coreTickers.includes(p.ticker))
        .map(PoolSimulator.toPoolMetrics);

    // Record real blocks for producing pools across epochs 8 and 9 so they pass liveEpochs=2.
    let height = 100;
    for (const ticker of PRODUCING_POOL_TICKERS) {
      const hash = sim.findPool(ticker)!.hash;
      for (const ep of [8, 9]) {
        sim.recordRealBlock(hash, ep, height++);
        sim.recordRealBlock(hash, ep, height++);
      }
    }

    // Healthy start: undelegated account picks KELP; account on KELP stays.
    expect(decideRebalance(coreMetrics(10), null, DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "move",
      poolId: idOf("KELP"),
      reason: { code: "not_delegated" },
    });
    expect(decideRebalance(coreMetrics(10), idOf("KELP"), DEFAULT_OPTIMIZER_THRESHOLDS).action).toBe(
      "stay",
    );

    // Stopped KELP -> operator moves to NORTH with code `no_blocks`.
    sim.setState("KELP", "stopped");
    const stopMove = decideRebalance(coreMetrics(10), idOf("KELP"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(stopMove).toEqual({
      action: "move",
      poolId: idOf("NORTH"),
      reason: { code: "no_blocks", epochsWithoutBlocks: 2, liveEpochs: 2 },
    });

    // Saturated KELP -> operator moves to NORTH with code `saturated`.
    sim.setState("KELP", "saturated");
    const satMove = decideRebalance(coreMetrics(10), idOf("KELP"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(satMove.action).toBe("move");
    if (satMove.action === "move") {
      expect(satMove.poolId).toBe(idOf("NORTH"));
      expect(satMove.reason.code).toBe("saturated");
    }

    // Retiring KELP -> operator moves to NORTH with code `retiring` (retires in 2 epochs).
    sim.setState("KELP", "retiring");
    const retMove = decideRebalance(coreMetrics(10), idOf("KELP"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(retMove).toEqual({
      action: "move",
      poolId: idOf("NORTH"),
      reason: { code: "retiring", retiringEpoch: 12 },
    });

    // Second incident on NORTH (retiring) -> operator moves to TIDE (next producing pool).
    sim.setState("NORTH", "retiring");
    const secondMove = decideRebalance(coreMetrics(10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(secondMove).toEqual({
      action: "move",
      poolId: idOf("TIDE"),
      reason: { code: "retiring", retiringEpoch: 12 },
    });
  });

  it("reports 0 blocks for producing pools until real blocks arrive, deduplicates by height, and honours stopped override", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);
    const north = sim.findPool("NORTH")!;

    // Before any real block is recorded, a producing pool reports 0 (never simulated counts).
    const before = sim.metricsFor(north, 10, 5);
    expect(before.recent.every((e) => e.blocks === 0)).toBe(true);

    for (let i = 0; i < 7; i++) sim.recordRealBlock(north.hash, 8, 100 + i);
    for (let i = 0; i < 4; i++) sim.recordRealBlock(north.hash, 9, 200 + i);
    // Re-recording already-seen heights must not add to the count.
    sim.recordRealBlock(north.hash, 8, 100);
    sim.recordRealBlock(north.hash, 9, 203);

    const healthy = sim.metricsFor(north, 10, 5);
    expect(healthy.recent.find((e) => e.epoch === 9)?.blocks).toBe(4);
    expect(healthy.recent.find((e) => e.epoch === 8)?.blocks).toBe(7);
    expect(healthy.recent.find((e) => e.epoch === 7)?.blocks).toBe(0);

    sim.setState("NORTH", "stopped");
    const stopped = sim.metricsFor(north, 10, 5);
    expect(stopped.recent[0]?.blocks).toBe(0);
    expect(stopped.recent[1]?.blocks).toBe(0);
  });

  it("replaces a rolled-back block when a height's block hash changes and retracts blocks above a shorter tip", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);
    const north = sim.findPool("NORTH")!;
    const tide = sim.findPool("TIDE")!;

    sim.recordRealBlock(north.hash, 8, 50, "hash-50-a");
    sim.recordRealBlock(north.hash, 8, 51, "hash-51-a");
    sim.recordRealBlock(tide.hash, 8, 52, "hash-52-a");
    // Re-recording the exact same height + hash must not double-count.
    sim.recordRealBlock(north.hash, 8, 51, "hash-51-a");

    expect(sim.metricsFor(north, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(2);
    expect(sim.metricsFor(tide, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(1);

    // Rollback replaces height 51 (different hash) from NORTH to TIDE.
    sim.recordRealBlock(tide.hash, 8, 51, "hash-51-b");
    expect(sim.metricsFor(north, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(1);
    expect(sim.metricsFor(tide, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(2);

    // Rollback replaces height 50 from NORTH to a non-producing pool (genesis).
    sim.recordRealBlock("ff".repeat(28), 8, 50, "hash-50-b");
    expect(sim.metricsFor(north, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(0);
    expect(sim.metricsFor(tide, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(2);

    // Chain retraction above height 51 drops height 52 (TIDE).
    sim.retractBlocksAbove(51);
    expect(sim.metricsFor(tide, 9, 5).recent.find((e) => e.epoch === 8)?.blocks).toBe(1);
  });
});

describe("simulatorPoolSource and createPoolSource", () => {
  it("fetches and deserialises PoolMetrics from GET /pools", async () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);
    const snap = sim.snapshot(10);

    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      expect(url).toBe("http://127.0.0.1:8787/pools");
      return new Response(JSON.stringify({ epoch: 10, simulated: true, pools: snap }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const source = simulatorPoolSource("http://127.0.0.1:8787", { fetch: fakeFetch });
    const northId = sim.findPool("NORTH")!.id;
    const kelpId = sim.findPool("KELP")!.id;
    const res = await source.fetchPools([kelpId, northId]);

    expect(res).toHaveLength(2);
    expect(res[0]!.ticker).toBe("KELP");
    expect(res[0]!.fixedCost).toBe(170_000_000n);
    expect(res[1]!.ticker).toBe("NORTH");
    expect(res[1]!.margin).toBe(0.01);
  });

  it("createPoolSource returns null on yaci without simulatorUrl and a PoolSource when configured", () => {
    const prev = process.env.VIGIL_POOL_SIMULATOR_URL;
    delete process.env.VIGIL_POOL_SIMULATOR_URL;
    try {
      const env = {
        network: "preprod" as const,
        networkId: 0 as const,
        provider: { kind: "yaci" as const, url: "http://localhost:8080/api/v1/" },
      };
      expect(createPoolSource(env)).toBeNull();
      expect(createPoolSource(env, { simulatorUrl: "http://127.0.0.1:8787" })).not.toBeNull();
    } finally {
      if (prev !== undefined) process.env.VIGIL_POOL_SIMULATOR_URL = prev;
    }
  });
});

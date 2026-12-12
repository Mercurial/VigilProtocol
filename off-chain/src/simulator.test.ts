import { serializePoolId } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { createPoolSource } from "./node.js";
import {
  checkPoolEligibility,
  decideRebalance,
  DEFAULT_OPTIMIZER_THRESHOLDS,
  scorePool,
} from "./optimizer.js";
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

  it("reports zero blocks, zero saturation, and zero return for non-producing pools, and ranks producing pools in margin order", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);

    for (const epoch of [6, 10, 25, 60]) {
      const snap = sim.snapshot(epoch);
      const byTicker = new Map(snap.map((p) => [p.ticker, p]));

      for (const row of snap) {
        if (!row.producing) {
          expect(row.saturation, `${row.ticker} saturation`).toBe(0);
          expect(row.retiringEpoch, `${row.ticker} retiringEpoch`).toBeNull();
          expect(row.simState, `${row.ticker} simState`).toBe("healthy");
          expect(row.recent.every((e) => e.blocks === 0 && e.delegatorReturn === 0)).toBe(true);
          expect(
            checkPoolEligibility(PoolSimulator.toPoolMetrics(row), DEFAULT_OPTIMIZER_THRESHOLDS),
          ).toEqual({ code: "no_blocks", epochsWithoutBlocks: 2, liveEpochs: 2 });
        } else {
          expect(row.saturation).toBeGreaterThanOrEqual(0.05);
          expect(row.saturation).toBeLessThanOrEqual(0.85);
        }
      }

      // Producing pools remain strictly ordered by return (NORTH > TIDE > REEF > GULL).
      const prodScores = PRODUCING_POOL_TICKERS.map((t) =>
        scorePool(PoolSimulator.toPoolMetrics(byTicker.get(t)!)),
      );
      for (let i = 0; i < prodScores.length - 1; i++) {
        expect(prodScores[i]!).toBeGreaterThan(prodScores[i + 1]!);
      }
    }
  });

  it("opens on NORTH (core, solo) and REEF (green), moves off non-producing pools, and handles incidents", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);
    const idOf = (ticker: string) => sim.findPool(ticker)!.id;

    const groupMetrics = (group: string, epoch: number) => {
      const tickers = DEVNET_GROUP_TICKERS[group]!;
      return sim
        .snapshot(epoch)
        .filter((p) => tickers.includes(p.ticker))
        .map(PoolSimulator.toPoolMetrics);
    };

    // Record real blocks for producing pools across epochs 8 and 9 so they pass liveEpochs=2.
    let height = 100;
    for (const ticker of PRODUCING_POOL_TICKERS) {
      const hash = sim.findPool(ticker)!.hash;
      for (const ep of [8, 9]) {
        sim.recordRealBlock(hash, ep, height++);
        sim.recordRealBlock(hash, ep, height++);
      }
    }

    // Even though KELP, HELM, KEEL are listed first in their groups, new accounts start on NORTH, NORTH, REEF.
    expect(decideRebalance(groupMetrics("core", 10), null, DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "move",
      poolId: idOf("NORTH"),
      reason: { code: "not_delegated" },
    });
    expect(decideRebalance(groupMetrics("solo", 10), null, DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "move",
      poolId: idOf("NORTH"),
      reason: { code: "not_delegated" },
    });
    expect(decideRebalance(groupMetrics("green", 10), null, DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "move",
      poolId: idOf("REEF"),
      reason: { code: "not_delegated" },
    });
    expect(decideRebalance(groupMetrics("core", 10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS).action).toBe(
      "stay",
    );

    // An account on a non-producing pool (KELP) is moved to NORTH through the normal no_blocks rule.
    expect(decideRebalance(groupMetrics("core", 10), idOf("KELP"), DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "move",
      poolId: idOf("NORTH"),
      reason: { code: "no_blocks", epochsWithoutBlocks: 2, liveEpochs: 2 },
    });

    // Stopped NORTH -> operator moves to TIDE with code `no_blocks`.
    sim.setState("NORTH", "stopped");
    const stopMove = decideRebalance(groupMetrics("core", 10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(stopMove).toEqual({
      action: "move",
      poolId: idOf("TIDE"),
      reason: { code: "no_blocks", epochsWithoutBlocks: 2, liveEpochs: 2 },
    });

    // Saturated NORTH -> operator moves to TIDE with code `saturated`.
    sim.setState("NORTH", "saturated");
    const satMove = decideRebalance(groupMetrics("core", 10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(satMove.action).toBe("move");
    if (satMove.action === "move") {
      expect(satMove.poolId).toBe(idOf("TIDE"));
      expect(satMove.reason.code).toBe("saturated");
    }

    // Retiring NORTH -> operator moves to TIDE with code `retiring` (retires in 2 epochs).
    sim.setState("NORTH", "retiring");
    const retMove = decideRebalance(groupMetrics("core", 10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS);
    expect(retMove).toEqual({
      action: "move",
      poolId: idOf("TIDE"),
      reason: { code: "retiring", retiringEpoch: 12 },
    });

    // Flagging every producing pool in a group stays with no_eligible_pool (never falls back to KELP/HELM/KEEL).
    sim.setState("TIDE", "stopped");
    sim.setState("REEF", "saturated");
    sim.setState("GULL", "retiring");
    expect(decideRebalance(groupMetrics("core", 10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "stay",
      reason: { code: "no_eligible_pool" },
    });
    expect(decideRebalance(groupMetrics("solo", 10), idOf("NORTH"), DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "stay",
      reason: { code: "no_eligible_pool" },
    });
    expect(decideRebalance(groupMetrics("green", 10), idOf("REEF"), DEFAULT_OPTIMIZER_THRESHOLDS)).toEqual({
      action: "stay",
      reason: { code: "no_eligible_pool" },
    });
  });

  it("refuses simulated incidents on non-producing pools", () => {
    const pools = makeDevnetPools();
    const sim = new PoolSimulator(pools);

    for (const ticker of ["KELP", "HELM", "KEEL", "MAST"]) {
      for (const state of ["stopped", "retiring", "saturated", "healthy"] as const) {
        expect(() => sim.setState(ticker, state)).toThrow(/does not run a block-producing node/);
      }
    }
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
    expect(stopped.recent[0]?.delegatorReturn).toBe(0);
    expect(stopped.recent[1]?.delegatorReturn).toBe(0);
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
    expect(res[0]!.fixedCost).toBe(BigInt(sim.findPool("KELP")!.fixedCost));
    expect(res[0]!.saturation).toBe(0);
    expect(res[0]!.recent.every((e) => e.blocks === 0 && e.delegatorReturn === 0)).toBe(true);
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

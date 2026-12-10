import { describe, expect, it } from "vitest";

import {
  checkPoolEligibility,
  decideRebalance,
  formatDecision,
  type OptimizerThresholds,
  type PoolEpochMetrics,
  type PoolMetrics,
  scorePool,
} from "./optimizer.js";

const THRESHOLDS: OptimizerThresholds = {
  maxSaturation: 0.95,
  minImprovement: 0.05,
  liveEpochs: 3,
};

function epochs(returns: number[], blocks: number[] = returns.map(() => 10)): PoolEpochMetrics[] {
  return returns.map((delegatorReturn, i) => ({
    epoch: 328 - i,
    blocks: blocks[i] ?? 10,
    delegatorReturn,
  }));
}

function pool(overrides: Partial<PoolMetrics> & { id: string }): PoolMetrics {
  return {
    ticker: overrides.id.toUpperCase(),
    name: `${overrides.id} pool`,
    retired: false,
    retiringEpoch: null,
    saturation: 0.5,
    margin: 0.02,
    fixedCost: 170_000_000n,
    pledge: 100_000_000_000n,
    pledgeMet: true,
    recent: epochs([0.03, 0.03, 0.03, 0.03, 0.03]),
    ...overrides,
  };
}

describe("Rebalance optimizer", () => {
  it("scores a pool by mean recent delegatorReturn without re-subtracting pool fees", () => {
    const lowFee = pool({
      id: "low-fee",
      margin: 0.01,
      fixedCost: 170_000_000n,
      recent: epochs([0.02, 0.04, 0.03]),
    });
    const highFee = pool({
      id: "high-fee",
      margin: 0.25,
      fixedCost: 1_000_000_000n,
      recent: epochs([0.02, 0.04, 0.03]),
    });
    expect(scorePool(lowFee)).toBeCloseTo(0.03, 10);
    expect(scorePool(highFee)).toBeCloseTo(0.03, 10);
    expect(scorePool(pool({ id: "empty", recent: [] }))).toBe(0);
  });

  // --- One test per reason code ---

  it("code: not_delegated — moves to the best eligible pool", () => {
    const a = pool({ id: "pool-a", recent: epochs([0.02, 0.02, 0.02]) });
    const b = pool({ id: "pool-b", recent: epochs([0.04, 0.04, 0.04]) });
    const decision = decideRebalance([a, b], null, THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "pool-b",
      reason: { code: "not_delegated" },
    });
    expect(formatDecision(decision)).toContain("not delegated");
  });

  it("code: outside_group — moves when current pool is not in the group", () => {
    const a = pool({ id: "pool-a", recent: epochs([0.03, 0.03, 0.03]) });
    const decision = decideRebalance([a], "removed-pool", THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "pool-a",
      reason: { code: "outside_group", currentPoolId: "removed-pool" },
    });
    expect(formatDecision(decision)).toContain("removed-pool");
  });

  it("code: retired — moves when current pool is retired", () => {
    const cur = pool({ id: "cur", retired: true, retiringEpoch: 300 });
    const alt = pool({ id: "alt" });
    const decision = decideRebalance([cur, alt], "cur", THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "alt",
      reason: { code: "retired", retiringEpoch: 300 },
    });
    expect(formatDecision(decision)).toContain("retired at epoch 300");
  });

  it("code: retiring — moves when current pool has a retiringEpoch", () => {
    const cur = pool({ id: "cur", retiringEpoch: 335 });
    const alt = pool({ id: "alt" });
    const decision = decideRebalance([cur, alt], "cur", THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "alt",
      reason: { code: "retiring", retiringEpoch: 335 },
    });
    expect(formatDecision(decision)).toContain("retiring at epoch 335");
  });

  it("code: saturated — moves when current pool reaches maxSaturation", () => {
    const cur = pool({ id: "cur", saturation: 0.98 });
    const alt = pool({ id: "alt" });
    const decision = decideRebalance([cur, alt], "cur", THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "alt",
      reason: { code: "saturated", saturation: 0.98, maxSaturation: 0.95 },
    });
    expect(formatDecision(decision)).toContain("98.00%");
  });

  it("code: pledge_not_met — moves when current pool misses its pledge", () => {
    const cur = pool({ id: "cur", pledge: 500_000_000_000n, pledgeMet: false });
    const alt = pool({ id: "alt" });
    const decision = decideRebalance([cur, alt], "cur", THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "alt",
      reason: { code: "pledge_not_met", pledge: 500_000_000_000n },
    });
    expect(formatDecision(decision)).toContain("pledge not met");
  });

  it("code: no_blocks — moves when current pool has zero blocks or missing epochs in liveEpochs", () => {
    const cur = pool({
      id: "cur",
      recent: epochs([0.04, 0, 0.04, 0.04], [5, 0, 4, 3]),
    });
    const alt = pool({ id: "alt" });
    const decision = decideRebalance([cur, alt], "cur", THRESHOLDS);
    expect(decision).toEqual({
      action: "move",
      poolId: "alt",
      reason: { code: "no_blocks", epochsWithoutBlocks: 1, liveEpochs: 3 },
    });
    expect(formatDecision(decision)).toContain("1 of last 3 epochs without blocks");

    const tooFewEpochs = pool({ id: "new", recent: epochs([0.04, 0.04], [5, 5]) });
    expect(checkPoolEligibility(tooFewEpochs, THRESHOLDS)).toEqual({
      code: "no_blocks",
      epochsWithoutBlocks: 1,
      liveEpochs: 3,
    });
  });

  it("code: better_return — moves when best eligible pool beats current by more than minImprovement", () => {
    const cur = pool({ id: "cur", recent: epochs([0.03, 0.03, 0.03]) });
    const best = pool({ id: "best", recent: epochs([0.035, 0.035, 0.035]) });
    const decision = decideRebalance([cur, best], "cur", THRESHOLDS);
    expect(decision.action).toBe("move");
    if (decision.action === "move") {
      expect(decision.poolId).toBe("best");
      expect(decision.reason.code).toBe("better_return");
      if (decision.reason.code === "better_return") {
        expect(decision.reason.currentReturn).toBeCloseTo(0.03, 10);
        expect(decision.reason.bestReturn).toBeCloseTo(0.035, 10);
      }
    }
    expect(formatDecision(decision)).toContain("3.50%");
  });

  it("code: healthy — stays when current pool is eligible and within minImprovement", () => {
    const cur = pool({ id: "cur", recent: epochs([0.03, 0.03, 0.03]) });
    const slightlyBetter = pool({ id: "alt", recent: epochs([0.031, 0.031, 0.031]) });
    const decision = decideRebalance([cur, slightlyBetter], "cur", THRESHOLDS);
    expect(decision.action).toBe("stay");
    if (decision.action === "stay") {
      expect(decision.reason.code).toBe("healthy");
      if (decision.reason.code === "healthy") {
        expect(decision.reason.currentReturn).toBeCloseTo(0.03, 10);
        expect(decision.reason.bestReturn).toBeCloseTo(0.031, 10);
      }
    }
    expect(formatDecision(decision)).toContain("healthy");
  });

  it("code: no_eligible_pool — stays on an empty group or when every pool is ineligible", () => {
    expect(decideRebalance([], null, THRESHOLDS)).toEqual({
      action: "stay",
      reason: { code: "no_eligible_pool" },
    });

    const ineligible = [
      pool({ id: "a", retired: true }),
      pool({ id: "b", retiringEpoch: 332 }),
      pool({ id: "c", saturation: 0.95 }),
      pool({ id: "d", pledgeMet: false }),
      pool({ id: "e", recent: epochs([0.03, 0, 0.03], [5, 0, 5]) }),
    ];
    const decision = decideRebalance(ineligible, "a", THRESHOLDS);
    expect(decision).toEqual({
      action: "stay",
      reason: { code: "no_eligible_pool" },
    });
    expect(formatDecision(decision)).toContain("no eligible pool");
  });

  // --- First-failed-condition precedence ---

  it("reports the first failed eligibility condition in priority order", () => {
    const multiBad = pool({
      id: "cur",
      retired: true,
      retiringEpoch: 330,
      saturation: 1.0,
      pledgeMet: false,
      recent: [],
    });
    const alt = pool({ id: "alt" });
    expect(decideRebalance([multiBad, alt], "cur", THRESHOLDS).reason.code).toBe("retired");
    expect(
      decideRebalance([{ ...multiBad, retired: false }, alt], "cur", THRESHOLDS).reason.code,
    ).toBe("retiring");
    expect(
      decideRebalance(
        [{ ...multiBad, retired: false, retiringEpoch: null }, alt],
        "cur",
        THRESHOLDS,
      ).reason.code,
    ).toBe("saturated");
    expect(
      decideRebalance(
        [{ ...multiBad, retired: false, retiringEpoch: null, saturation: 0.5 }, alt],
        "cur",
        THRESHOLDS,
      ).reason.code,
    ).toBe("pledge_not_met");
  });

  // --- Threshold boundaries ---

  it("enforces exact threshold boundaries for saturation, liveEpochs, and relative minImprovement", () => {
    const atSat = pool({ id: "at-sat", saturation: 0.95 });
    const belowSat = pool({ id: "below-sat", saturation: 0.9499 });
    expect(checkPoolEligibility(atSat, THRESHOLDS)?.code).toBe("saturated");
    expect(checkPoolEligibility(belowSat, THRESHOLDS)).toBeNull();

    // Zero blocks in epoch 4 (outside liveEpochs=3) is allowed; 1 block in each of last 3 passes.
    const olderZero = pool({
      id: "older-zero",
      recent: epochs([0.03, 0.03, 0.03, 0, 0], [1, 1, 1, 0, 0]),
    });
    expect(checkPoolEligibility(olderZero, THRESHOLDS)).toBeNull();

    // Exact relative improvement boundary: bestReturn == currentReturn * (1 + minImprovement) -> stay.
    const cur = pool({ id: "cur", recent: epochs([0.04, 0.04, 0.04]) });
    const exactBoundary = pool({
      id: "exact",
      recent: epochs([0.04 * 1.05, 0.04 * 1.05, 0.04 * 1.05]),
    });
    const justAbove = pool({
      id: "above",
      recent: epochs([0.04 * 1.05 + 1e-6, 0.04 * 1.05 + 1e-6, 0.04 * 1.05 + 1e-6]),
    });
    expect(decideRebalance([cur, exactBoundary], "cur", THRESHOLDS).action).toBe("stay");
    expect(decideRebalance([cur, justAbove], "cur", THRESHOLDS)).toMatchObject({
      action: "move",
      poolId: "above",
      reason: { code: "better_return" },
    });
  });

  // --- Ties ---

  it("stays on current pool on a return tie and picks deterministically when moving", () => {
    const a = pool({ id: "pool-a", recent: epochs([0.03, 0.03, 0.03]) });
    const b = pool({ id: "pool-b", recent: epochs([0.03, 0.03, 0.03]) });

    const stayZeroThreshold = decideRebalance([a, b], "pool-b", {
      ...THRESHOLDS,
      minImprovement: 0,
    });
    expect(stayZeroThreshold).toEqual({
      action: "stay",
      reason: { code: "healthy", currentReturn: 0.03, bestReturn: 0.03 },
    });

    const moveTie = decideRebalance([a, b], null, THRESHOLDS);
    expect(moveTie).toEqual({
      action: "move",
      poolId: "pool-a",
      reason: { code: "not_delegated" },
    });
  });
});

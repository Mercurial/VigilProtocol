import { describe, expect, it } from "vitest";

import {
  decideRebalance,
  expectedReturn,
  type OptimizerThresholds,
  type PoolMetrics,
} from "./optimizer.js";

const THRESHOLDS: OptimizerThresholds = {
  maxSaturation: 0.95,
  minImprovement: 0.02,
};

function pool(overrides: Partial<PoolMetrics> & { id: string }): PoolMetrics {
  return {
    retired: false,
    retiring: false,
    saturation: 0.5,
    margin: 0.02,
    fixedCost: 170_000_000,
    performance: 1.0,
    ...overrides,
  };
}

describe("Rebalance optimizer", () => {
  it("never chooses a retired, retiring, or saturated pool", () => {
    const pools = [
      pool({ id: "retired-top", retired: true, margin: 0, fixedCost: 0, performance: 1.2 }),
      pool({ id: "retiring-top", retiring: true, margin: 0, fixedCost: 0, performance: 1.2 }),
      pool({ id: "sat-top", saturation: 0.95, margin: 0, fixedCost: 0, performance: 1.2 }),
      pool({ id: "healthy", margin: 0.03, performance: 0.95 }),
    ];
    const decision = decideRebalance(pools, null, THRESHOLDS);
    expect(decision.action).toBe("move");
    if (decision.action === "move") expect(decision.poolId).toBe("healthy");
  });

  it("stays when no eligible pool exists in the group", () => {
    const pools = [
      pool({ id: "a", retired: true }),
      pool({ id: "b", retiring: true }),
      pool({ id: "c", saturation: 1.0 }),
    ];
    expect(decideRebalance(pools, "a", THRESHOLDS).action).toBe("stay");
    expect(decideRebalance([], "a", THRESHOLDS).action).toBe("stay");
  });

  it("leaves the current pool if it is retired, retiring, or saturated", () => {
    const fallback = pool({ id: "safe", margin: 0.04, performance: 0.92 });

    for (const bad of [
      pool({ id: "cur", retired: true }),
      pool({ id: "cur", retiring: true }),
      pool({ id: "cur", saturation: 0.96 }),
    ]) {
      const decision = decideRebalance([bad, fallback], "cur", THRESHOLDS);
      expect(decision.action).toBe("move");
      if (decision.action === "move") expect(decision.poolId).toBe("safe");
    }
  });

  it("stays when a better pool does not beat current by more than minImprovement", () => {
    const cur = pool({ id: "cur", margin: 0.02, performance: 0.99 });
    const slightlyBetter = pool({ id: "better", margin: 0.015, performance: 1.0 });
    expect(expectedReturn(slightlyBetter) - expectedReturn(cur)).toBeLessThanOrEqual(
      THRESHOLDS.minImprovement,
    );
    expect(decideRebalance([cur, slightlyBetter], "cur", THRESHOLDS).action).toBe("stay");
  });

  it("moves when another allowed pool beats current by more than minImprovement", () => {
    const cur = pool({ id: "cur", margin: 0.05, fixedCost: 340_000_000, performance: 0.9 });
    const better = pool({ id: "better", margin: 0.01, fixedCost: 170_000_000, performance: 1.0 });
    const decision = decideRebalance([cur, better], "cur", THRESHOLDS);
    expect(decision.action).toBe("move");
    if (decision.action === "move") expect(decision.poolId).toBe("better");
  });

  it("stays when the current pool is already the best healthy pool", () => {
    const best = pool({ id: "best", margin: 0.01, performance: 1.0 });
    const worse = pool({ id: "worse", margin: 0.04, performance: 0.95 });
    expect(decideRebalance([best, worse], "best", THRESHOLDS).action).toBe("stay");
  });

  it("moves to the best allowed pool if current pool is outside the group", () => {
    const p1 = pool({ id: "p1", margin: 0.04 });
    const p2 = pool({ id: "p2", margin: 0.01 });
    const decision = decideRebalance([p1, p2], "removed-pool", THRESHOLDS);
    expect(decision.action).toBe("move");
    if (decision.action === "move") expect(decision.poolId).toBe("p2");
  });

  it("ranks pools using performance, margin, and fixed cost", () => {
    const lowCost = pool({ id: "low", fixedCost: 170_000_000, margin: 0.02, performance: 1.0 });
    const highCost = pool({ id: "high", fixedCost: 1_000_000_000, margin: 0.02, performance: 1.0 });
    expect(expectedReturn(lowCost)).toBeGreaterThan(expectedReturn(highCost));
  });
});

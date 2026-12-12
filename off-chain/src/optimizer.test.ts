import { serializePoolId } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  canonicalPoolId,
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
    expect(formatDecision(decision)).toBe("Move to alt: the current pool retired at epoch 300.");
    expect(
      formatDecision({ action: "move", poolId: "alt", reason: { code: "retired", retiringEpoch: null } }),
    ).toBe("Move to alt: the current pool is retired.");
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
    expect(formatDecision(decision)).toBe("Move to alt: the current pool is retiring at epoch 335.");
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
    expect(formatDecision(decision)).toBe("Move to alt: the current pool is saturated (98.00% >= 95.00%).");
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
    expect(formatDecision(decision)).toBe(
      "Move to alt: the current pool did not meet its declared pledge (500000000000 lovelace).",
    );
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
    expect(formatDecision(decision)).toBe(
      "Move to alt: the current pool made no blocks in 1 of the last 3 epochs.",
    );
    expect(
      formatDecision({
        action: "move",
        poolId: "GRADA",
        reason: { code: "no_blocks", epochsWithoutBlocks: 2, liveEpochs: 2 },
      }),
    ).toBe("Move to GRADA: the current pool made no blocks in the last 2 epochs.");
    expect(
      formatDecision({
        action: "move",
        poolId: "GRADA",
        reason: { code: "no_blocks", epochsWithoutBlocks: 1, liveEpochs: 1 },
      }),
    ).toBe("Move to GRADA: the current pool made no blocks in the last epoch.");

    const tooFewEpochs = pool({ id: "new", recent: epochs([0.04, 0.04], [5, 5]) });
    expect(checkPoolEligibility(tooFewEpochs, THRESHOLDS)).toEqual({
      code: "no_blocks",
      epochsWithoutBlocks: 1,
      liveEpochs: 3,
    });

    // A pool with no blocks is also never chosen as a destination, even if listed first with a higher return.
    const deadHighReturn = pool({
      id: "dead-high",
      recent: epochs([0.09, 0.09, 0.09], [0, 0, 0]),
    });
    expect(decideRebalance([deadHighReturn, alt], null, THRESHOLDS)).toEqual({
      action: "move",
      poolId: "alt",
      reason: { code: "not_delegated" },
    });
    expect(decideRebalance([deadHighReturn, alt], "alt", THRESHOLDS).action).toBe("stay");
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

  // --- Non-finite metrics ---

  it("never marks a pool with NaN or infinite metrics eligible and never picks a NaN score first", () => {
    const nanReturn = pool({ id: "nan-ret", recent: epochs([Number.NaN, 0.03, 0.03]) });
    const infReturn = pool({ id: "inf-ret", recent: epochs([Number.POSITIVE_INFINITY, 0.03, 0.03]) });
    const nanSat = pool({ id: "nan-sat", saturation: Number.NaN });
    const infSat = pool({ id: "inf-sat", saturation: Number.POSITIVE_INFINITY });
    const nanMargin = pool({ id: "nan-margin", margin: Number.NaN });
    const nanBlocks = pool({ id: "nan-blocks", recent: epochs([0.03, 0.03, 0.03], [Number.NaN, 5, 5]) });
    const healthy = pool({ id: "healthy", recent: epochs([0.03, 0.03, 0.03]) });

    for (const bad of [nanReturn, infReturn, nanSat, infSat, nanMargin, nanBlocks]) {
      expect(checkPoolEligibility(bad, THRESHOLDS)).toEqual({ code: "invalid_metrics" });
    }
    expect(Number.isNaN(scorePool(nanReturn))).toBe(true);

    // NaN score listed first must NOT win for an undelegated account.
    expect(decideRebalance([nanReturn, infSat, healthy], null, THRESHOLDS)).toEqual({
      action: "move",
      poolId: "healthy",
      reason: { code: "not_delegated" },
    });

    // Current pool with non-finite metrics moves with code: invalid_metrics.
    const invalidMove = decideRebalance([nanSat, healthy], "nan-sat", THRESHOLDS);
    expect(invalidMove).toEqual({
      action: "move",
      poolId: "healthy",
      reason: { code: "invalid_metrics" },
    });
    expect(formatDecision(invalidMove)).toBe(
      "Move to healthy: the current pool has invalid metrics.",
    );

    // Only invalid pools -> no_eligible_pool.
    expect(decideRebalance([nanReturn, nanSat, nanBlocks], null, THRESHOLDS)).toEqual({
      action: "stay",
      reason: { code: "no_eligible_pool" },
    });
  });

  // --- Pool id normalisation ---

  it("normalises hex and bech32 pool ids so equivalent ids are not treated as outside_group", () => {
    const hexA = "aa".repeat(28);
    const hexB = "bb".repeat(28);
    const bech32A = serializePoolId(hexA);
    const bech32B = serializePoolId(hexB);
    expect(canonicalPoolId(hexA.toUpperCase())).toBe(bech32A);

    const a = pool({ id: bech32A, recent: epochs([0.03, 0.03, 0.03]) });
    const b = pool({ id: hexB, recent: epochs([0.03, 0.03, 0.03]) });

    // Hex currentPoolId matching bech32 metric stays healthy instead of moving to itself.
    const stay = decideRebalance([a, b], hexA, THRESHOLDS);
    expect(stay.action).toBe("stay");
    expect(stay.reason.code).toBe("healthy");

    // Moving to a pool whose metric carried a hex id returns canonical bech32.
    const move = decideRebalance(
      [pool({ id: bech32A, retiringEpoch: 340 }), b],
      hexA,
      THRESHOLDS,
    );
    expect(move).toEqual({
      action: "move",
      poolId: bech32B,
      reason: { code: "retiring", retiringEpoch: 340 },
    });
  });

  // --- Cool-down ---

  it("delays better_return moves during cooldownEpochs and allows them once expired", () => {
    const cur = pool({ id: "cur", recent: epochs([0.03, 0.03, 0.03]) });
    const best = pool({ id: "best", recent: epochs([0.04, 0.04, 0.04]) });
    const thresholds: OptimizerThresholds = { ...THRESHOLDS, cooldownEpochs: 3 };

    const blocked = decideRebalance([cur, best], "cur", thresholds, {
      currentEpoch: 330,
      lastMoveEpoch: 328,
    });
    expect(blocked).toEqual({
      action: "stay",
      reason: {
        code: "cooldown",
        currentReturn: expect.closeTo(0.03, 10),
        bestReturn: expect.closeTo(0.04, 10),
        epochsSinceMove: 2,
        cooldownEpochs: 3,
      },
    });
    expect(formatDecision(blocked)).toContain("in cooldown (2 of 3 epochs");

    // Exact boundary: 3 epochs elapsed -> allowed.
    const allowed = decideRebalance([cur, best], "cur", thresholds, {
      currentEpoch: 331,
      lastMoveEpoch: 328,
    });
    expect(allowed.action).toBe("move");
    expect(allowed.reason.code).toBe("better_return");

    // Future-dated lastMoveEpoch is ignored.
    const futureIgnored = decideRebalance([cur, best], "cur", thresholds, {
      currentEpoch: 330,
      lastMoveEpoch: 999,
    });
    expect(futureIgnored.action).toBe("move");
    expect(futureIgnored.reason.code).toBe("better_return");
  });

  it("never delays hard-reason moves during cooldownEpochs", () => {
    const alt = pool({ id: "alt", recent: epochs([0.03, 0.03, 0.03]) });
    const thresholds: OptimizerThresholds = { ...THRESHOLDS, cooldownEpochs: 3 };
    const recentMove = { currentEpoch: 330, lastMoveEpoch: 330 };

    const hardCases: Array<{ cur: PoolMetrics; code: string }> = [
      { cur: pool({ id: "cur", retired: true, retiringEpoch: 329 }), code: "retired" },
      { cur: pool({ id: "cur", retiringEpoch: 332 }), code: "retiring" },
      { cur: pool({ id: "cur", saturation: 0.99 }), code: "saturated" },
      { cur: pool({ id: "cur", pledgeMet: false }), code: "pledge_not_met" },
      { cur: pool({ id: "cur", recent: epochs([0.03, 0, 0.03], [5, 0, 5]) }), code: "no_blocks" },
    ];
    for (const { cur, code } of hardCases) {
      const decision = decideRebalance([cur, alt], "cur", thresholds, recentMove);
      expect(decision.action).toBe("move");
      expect(decision.reason.code).toBe(code);
    }
  });
});

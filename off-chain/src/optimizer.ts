/** Completed-epoch metrics for one stake pool. */
export type PoolEpochMetrics = {
  epoch: number;
  blocks: number;
  /** Annualised delegators' return for this epoch as a fraction (e.g. 0.03 = 3%/yr), net of pool fees. */
  delegatorReturn: number;
};

/** Fetched stake-pool metrics used to evaluate eligibility and rank pools. */
export type PoolMetrics = {
  /** Bech32 stake pool id (`pool1...`). */
  id: string;
  ticker: string | null;
  name: string | null;
  retired: boolean;
  retiringEpoch: number | null;
  /** Live saturation as a fraction (`1.0` = 100% saturated). */
  saturation: number;
  /** Pool margin as a fraction (`0.02` = 2%). */
  margin: number;
  /** Pool fixed cost per epoch in lovelace. */
  fixedCost: bigint;
  /** Declared pool pledge in lovelace. */
  pledge: bigint;
  /** True when live pledge is at least the declared pledge. */
  pledgeMet: boolean;
  /** Last N completed epochs (default 5), newest first. */
  recent: PoolEpochMetrics[];
};

export type OptimizerThresholds = {
  /** Exclusive saturation ceiling as a fraction (e.g. `0.95`); saturated at `>= maxSaturation`. */
  maxSaturation: number;
  /**
   * Relative return improvement required to switch from an eligible pool
   * (e.g. `0.05` requires `bestReturn > currentReturn * 1.05`).
   */
  minImprovement: number;
  /** Number of most recent completed epochs that must each have at least one block. */
  liveEpochs: number;
};

export const DEFAULT_OPTIMIZER_THRESHOLDS: OptimizerThresholds = {
  maxSaturation: 0.95,
  minImprovement: 0.05,
  liveEpochs: 3,
};

export type PoolIneligibilityReason =
  | { code: "retired"; retiringEpoch: number | null }
  | { code: "retiring"; retiringEpoch: number }
  | { code: "saturated"; saturation: number; maxSaturation: number }
  | { code: "pledge_not_met"; pledge: bigint }
  | { code: "no_blocks"; epochsWithoutBlocks: number; liveEpochs: number };

export type MoveReason =
  | { code: "not_delegated" }
  | { code: "outside_group"; currentPoolId: string }
  | PoolIneligibilityReason
  | { code: "better_return"; currentReturn: number; bestReturn: number };

export type StayReason =
  | { code: "healthy"; currentReturn: number; bestReturn: number }
  | { code: "no_eligible_pool" };

export type DecisionReason = MoveReason | StayReason;

export type RebalanceDecision =
  | { action: "stay"; reason: StayReason }
  | { action: "move"; poolId: string; reason: MoveReason };

/**
 * Check whether a pool meets every eligibility condition, returning the first
 * failed condition or `null` when the pool is eligible.
 */
export function checkPoolEligibility(
  pool: PoolMetrics,
  thresholds: OptimizerThresholds,
): PoolIneligibilityReason | null {
  if (pool.retired) {
    return { code: "retired", retiringEpoch: pool.retiringEpoch };
  }
  if (pool.retiringEpoch !== null) {
    return { code: "retiring", retiringEpoch: pool.retiringEpoch };
  }
  if (pool.saturation >= thresholds.maxSaturation) {
    return {
      code: "saturated",
      saturation: pool.saturation,
      maxSaturation: thresholds.maxSaturation,
    };
  }
  if (!pool.pledgeMet) {
    return { code: "pledge_not_met", pledge: pool.pledge };
  }
  if (thresholds.liveEpochs > 0) {
    const window = pool.recent.slice(0, thresholds.liveEpochs);
    const zeroInWindow = window.filter((e) => e.blocks < 1).length;
    const missingEpochs = Math.max(0, thresholds.liveEpochs - window.length);
    const epochsWithoutBlocks = zeroInWindow + missingEpochs;
    if (epochsWithoutBlocks > 0) {
      return {
        code: "no_blocks",
        epochsWithoutBlocks,
        liveEpochs: thresholds.liveEpochs,
      };
    }
  }
  return null;
}

/**
 * Mean annualised delegator return across a pool's recent completed epochs.
 * Pool margin and fixed cost are already reflected in `delegatorReturn`.
 */
export function scorePool(pool: PoolMetrics): number {
  if (pool.recent.length === 0) return 0;
  const sum = pool.recent.reduce((acc, e) => acc + e.delegatorReturn, 0);
  return sum / pool.recent.length;
}

/** Decide whether to stay in `currentPoolId` or move to a better eligible pool in the group. */
export function decideRebalance(
  pools: readonly PoolMetrics[],
  currentPoolId: string | null,
  thresholds: OptimizerThresholds,
): RebalanceDecision {
  const eligible = pools.filter((p) => checkPoolEligibility(p, thresholds) === null);
  if (eligible.length === 0) {
    return { action: "stay", reason: { code: "no_eligible_pool" } };
  }

  let best = eligible[0]!;
  let bestReturn = scorePool(best);
  for (const pool of eligible.slice(1)) {
    const score = scorePool(pool);
    if (score > bestReturn) {
      best = pool;
      bestReturn = score;
    }
  }

  if (currentPoolId === null) {
    return { action: "move", poolId: best.id, reason: { code: "not_delegated" } };
  }

  const current = pools.find((p) => p.id === currentPoolId);
  if (!current) {
    return {
      action: "move",
      poolId: best.id,
      reason: { code: "outside_group", currentPoolId },
    };
  }

  const ineligible = checkPoolEligibility(current, thresholds);
  if (ineligible !== null) {
    return { action: "move", poolId: best.id, reason: ineligible };
  }

  const currentReturn = scorePool(current);
  const beatsThreshold =
    currentReturn <= 0
      ? bestReturn > currentReturn
      : bestReturn > currentReturn * (1 + thresholds.minImprovement);

  if (best.id !== current.id && beatsThreshold) {
    return {
      action: "move",
      poolId: best.id,
      reason: { code: "better_return", currentReturn, bestReturn },
    };
  }

  return {
    action: "stay",
    reason: { code: "healthy", currentReturn, bestReturn },
  };
}

function pct(fraction: number): string {
  return `${(fraction * 100).toFixed(2)}%`;
}

/** Render a pool ineligibility reason as short human-readable text. */
export function formatIneligibility(reason: PoolIneligibilityReason): string {
  switch (reason.code) {
    case "retired":
      return reason.retiringEpoch !== null
        ? `retired at epoch ${reason.retiringEpoch}`
        : "retired";
    case "retiring":
      return `retiring at epoch ${reason.retiringEpoch}`;
    case "saturated":
      return `saturated (${pct(reason.saturation)} >= ${pct(reason.maxSaturation)})`;
    case "pledge_not_met":
      return `pledge not met (${reason.pledge} lovelace declared)`;
    case "no_blocks":
      return `${reason.epochsWithoutBlocks} of last ${reason.liveEpochs} epochs without blocks`;
  }
}

/** Render a `RebalanceDecision` as one plain sentence for humans. */
export function formatDecision(decision: RebalanceDecision): string {
  if (decision.action === "stay") {
    const r = decision.reason;
    if (r.code === "no_eligible_pool") {
      return "Stay: no eligible pool in group.";
    }
    return `Stay: current pool is healthy (${pct(r.currentReturn)} vs best ${pct(r.bestReturn)}).`;
  }

  const target = decision.poolId;
  const r = decision.reason;
  switch (r.code) {
    case "not_delegated":
      return `Move to ${target}: account is not delegated.`;
    case "outside_group":
      return `Move to ${target}: current pool ${r.currentPoolId} is outside the group.`;
    case "better_return":
      return `Move to ${target}: return ${pct(r.bestReturn)} beats current ${pct(r.currentReturn)}.`;
    default:
      return `Move to ${target}: current pool is ${formatIneligibility(r)}.`;
  }
}

export type PoolMetrics = {
  id: string;
  retired: boolean;
  retiring: boolean;
  saturation: number;
  margin: number;
  fixedCost: number;
  performance: number;
};

export type OptimizerThresholds = {
  maxSaturation: number;
  minImprovement: number;
  /** Gross epoch pool reward in lovelace used to scale fixedCost (default 20k ADA). */
  referenceEpochReward?: number;
};

export type RebalanceDecision =
  | { action: "stay"; reason: string }
  | { action: "move"; poolId: string; reason: string };

const DEFAULT_REFERENCE_EPOCH_REWARD = 20_000_000_000;

/** Net delegator return score: recent performance reduced by fixed-cost drag and margin. */
export function expectedReturn(
  pool: PoolMetrics,
  referenceEpochReward = DEFAULT_REFERENCE_EPOCH_REWARD,
): number {
  const gross = Math.max(0, pool.performance);
  const fixedDrag = Math.max(0, pool.fixedCost) / referenceEpochReward;
  const margin = Math.min(1, Math.max(0, pool.margin));
  return Math.max(0, gross - fixedDrag) * (1 - margin);
}

/** Decide whether to stay in `currentPoolId` or move to a better allowed pool in the group. */
export function decideRebalance(
  pools: readonly PoolMetrics[],
  currentPoolId: string | null,
  thresholds: OptimizerThresholds,
): RebalanceDecision {
  const refReward = thresholds.referenceEpochReward ?? DEFAULT_REFERENCE_EPOCH_REWARD;
  const allowed = pools.filter(
    (p) => !p.retired && !p.retiring && p.saturation < thresholds.maxSaturation,
  );
  if (allowed.length === 0) {
    return { action: "stay", reason: "No eligible pool in group" };
  }

  let best = allowed[0]!;
  let bestScore = expectedReturn(best, refReward);
  for (const pool of allowed.slice(1)) {
    const score = expectedReturn(pool, refReward);
    if (score > bestScore) {
      best = pool;
      bestScore = score;
    }
  }

  const current = currentPoolId ? pools.find((p) => p.id === currentPoolId) : undefined;
  if (!current) {
    const why = currentPoolId ? `Current pool ${currentPoolId} is outside group` : "Not delegated";
    return { action: "move", poolId: best.id, reason: `${why}; move to ${best.id}` };
  }
  if (current.retired) {
    return { action: "move", poolId: best.id, reason: `Current pool ${current.id} is retired` };
  }
  if (current.retiring) {
    return { action: "move", poolId: best.id, reason: `Current pool ${current.id} is retiring` };
  }
  if (current.saturation >= thresholds.maxSaturation) {
    return {
      action: "move",
      poolId: best.id,
      reason: `Current pool ${current.id} is saturated (${current.saturation})`,
    };
  }

  const gain = bestScore - expectedReturn(current, refReward);
  if (best.id !== current.id && gain > thresholds.minImprovement) {
    return {
      action: "move",
      poolId: best.id,
      reason: `Pool ${best.id} beats ${current.id} by ${gain.toFixed(4)} (> ${thresholds.minImprovement})`,
    };
  }
  return { action: "stay", reason: `Current pool ${current.id} is healthy within threshold` };
}

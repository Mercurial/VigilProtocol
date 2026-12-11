import { serializePoolId } from "@meshsdk/core";

import { toPoolKeyHash } from "./settings.js";

const HEX_28_BYTES = /^[0-9a-fA-F]{56}$/;

/**
 * Normalise a stake pool id (56-char hex hash or bech32 `pool1...`) to its
 * canonical lowercase bech32 form. Non-Cardano test labels pass through trimmed.
 */
export function canonicalPoolId(id: string): string {
  const trimmed = id.trim();
  const lower = trimmed.toLowerCase();
  if (HEX_28_BYTES.test(lower) || lower.startsWith("pool1")) {
    return serializePoolId(toPoolKeyHash(lower));
  }
  return trimmed;
}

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
  /** Exclusive saturation ceiling as a fraction (e.g. `0.9`); saturated at `>= maxSaturation`. */
  maxSaturation: number;
  /**
   * Relative return improvement required to switch from an eligible pool
   * (e.g. `0.05` requires `bestReturn > currentReturn * 1.05`).
   */
  minImprovement: number;
  /** Number of most recent completed epochs that must each have at least one block. */
  liveEpochs: number;
  /** Minimum epochs since the last move before a `better_return` move is allowed (default 3). */
  cooldownEpochs?: number;
};

export const DEFAULT_OPTIMIZER_THRESHOLDS: Required<OptimizerThresholds> = {
  maxSaturation: 0.9,
  minImprovement: 0.05,
  liveEpochs: 2,
  cooldownEpochs: 3,
};

export type RebalanceContext = {
  currentEpoch: number;
  lastMoveEpoch: number | null;
};

export type PoolIneligibilityReason =
  | { code: "retired"; retiringEpoch: number | null }
  | { code: "retiring"; retiringEpoch: number }
  | { code: "invalid_metrics" }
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
  | {
      code: "cooldown";
      currentReturn: number;
      bestReturn: number;
      epochsSinceMove: number;
      cooldownEpochs: number;
    }
  | { code: "no_eligible_pool" };

export type DecisionReason = MoveReason | StayReason;

export type RebalanceDecision =
  | { action: "stay"; reason: StayReason }
  | { action: "move"; poolId: string; reason: MoveReason };

function hasInvalidMetrics(pool: PoolMetrics): boolean {
  if (!Number.isFinite(pool.saturation) || pool.saturation < 0) return true;
  if (!Number.isFinite(pool.margin) || pool.margin < 0) return true;
  if (pool.retiringEpoch !== null && !Number.isFinite(pool.retiringEpoch)) return true;
  for (const e of pool.recent) {
    if (
      !Number.isFinite(e.epoch) ||
      !Number.isFinite(e.blocks) ||
      e.blocks < 0 ||
      !Number.isFinite(e.delegatorReturn)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Check whether a pool meets every eligibility condition, returning the first
 * failed condition or `null` when the pool is eligible.
 */
export function checkPoolEligibility(
  pool: PoolMetrics,
  thresholds: OptimizerThresholds,
): PoolIneligibilityReason | null {
  if (pool.retired) {
    const retiringEpoch =
      pool.retiringEpoch !== null && Number.isFinite(pool.retiringEpoch)
        ? pool.retiringEpoch
        : null;
    return { code: "retired", retiringEpoch };
  }
  if (pool.retiringEpoch !== null && Number.isFinite(pool.retiringEpoch)) {
    return { code: "retiring", retiringEpoch: pool.retiringEpoch };
  }
  if (hasInvalidMetrics(pool) || !Number.isFinite(scorePool(pool))) {
    return { code: "invalid_metrics" };
  }
  if (!Number.isFinite(thresholds.maxSaturation) || pool.saturation >= thresholds.maxSaturation) {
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

/** True when a pool made zero blocks in every epoch of the `liveEpochs` window (or has no history). */
export function hasNoRecentBlocks(
  pool: Pick<PoolMetrics, "recent">,
  thresholds: Pick<OptimizerThresholds, "liveEpochs"> = DEFAULT_OPTIMIZER_THRESHOLDS,
): boolean {
  if (thresholds.liveEpochs <= 0) return false;
  return (
    pool.recent.length === 0 ||
    pool.recent.slice(0, thresholds.liveEpochs).every((e) => e.blocks < 1)
  );
}

/**
 * Mean annualised delegator return across a pool's recent completed epochs.
 * Pool margin and fixed cost are already reflected in `delegatorReturn`.
 * Returns `NaN` if any epoch return is non-finite.
 */
export function scorePool(pool: PoolMetrics): number {
  if (pool.recent.length === 0) return 0;
  let sum = 0;
  for (const e of pool.recent) {
    if (!Number.isFinite(e.delegatorReturn)) return Number.NaN;
    sum += e.delegatorReturn;
  }
  const mean = sum / pool.recent.length;
  return Number.isFinite(mean) ? mean : Number.NaN;
}

/** Decide whether to stay in `currentPoolId` or move to a better eligible pool in the group. */
export function decideRebalance(
  pools: readonly PoolMetrics[],
  currentPoolId: string | null,
  thresholds: OptimizerThresholds,
  context?: RebalanceContext,
): RebalanceDecision {
  if (!Number.isFinite(thresholds.maxSaturation) || !Number.isFinite(thresholds.minImprovement)) {
    throw new Error("Optimizer thresholds must be finite");
  }

  const normalized = pools.map((pool) => ({ pool, id: canonicalPoolId(pool.id) }));
  const currentId = currentPoolId !== null ? canonicalPoolId(currentPoolId) : null;

  const eligible = normalized.filter(
    (entry) =>
      checkPoolEligibility(entry.pool, thresholds) === null &&
      Number.isFinite(scorePool(entry.pool)),
  );
  if (eligible.length === 0) {
    return { action: "stay", reason: { code: "no_eligible_pool" } };
  }

  let best = eligible[0]!;
  let bestReturn = scorePool(best.pool);
  for (const entry of eligible.slice(1)) {
    const score = scorePool(entry.pool);
    if (Number.isFinite(score) && score > bestReturn) {
      best = entry;
      bestReturn = score;
    }
  }

  if (currentId === null) {
    return { action: "move", poolId: best.id, reason: { code: "not_delegated" } };
  }

  const current = normalized.find((e) => e.id === currentId);
  if (!current) {
    return {
      action: "move",
      poolId: best.id,
      reason: { code: "outside_group", currentPoolId: currentId },
    };
  }

  const ineligible = checkPoolEligibility(current.pool, thresholds);
  if (ineligible !== null) {
    return { action: "move", poolId: best.id, reason: ineligible };
  }

  const currentReturn = scorePool(current.pool);
  const beatsThreshold =
    currentReturn <= 0
      ? bestReturn > currentReturn
      : bestReturn > currentReturn * (1 + thresholds.minImprovement);

  if (best.id !== current.id && beatsThreshold) {
    const cooldownEpochs =
      thresholds.cooldownEpochs ?? DEFAULT_OPTIMIZER_THRESHOLDS.cooldownEpochs;
    if (
      cooldownEpochs > 0 &&
      context &&
      context.lastMoveEpoch !== null &&
      Number.isFinite(context.currentEpoch) &&
      Number.isFinite(context.lastMoveEpoch) &&
      context.lastMoveEpoch <= context.currentEpoch
    ) {
      const epochsSinceMove = context.currentEpoch - context.lastMoveEpoch;
      if (epochsSinceMove < cooldownEpochs) {
        return {
          action: "stay",
          reason: {
            code: "cooldown",
            currentReturn,
            bestReturn,
            epochsSinceMove,
            cooldownEpochs,
          },
        };
      }
    }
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
    case "invalid_metrics":
      return "invalid metrics (non-finite number)";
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
    if (r.code === "cooldown") {
      return (
        `Stay: in cooldown (${r.epochsSinceMove} of ${r.cooldownEpochs} epochs since last move; ` +
        `return ${pct(r.currentReturn)} vs best ${pct(r.bestReturn)}).`
      );
    }
    return `Stay: current pool is healthy (${pct(r.currentReturn)} vs best ${pct(r.bestReturn)}).`;
  }

  const target = decision.poolId;
  const r = decision.reason;
  switch (r.code) {
    case "not_delegated":
      return `Move to ${target}: account is not delegated.`;
    case "outside_group":
      return `Move to ${target}: the current pool ${r.currentPoolId} is outside the group.`;
    case "retired":
      return r.retiringEpoch !== null
        ? `Move to ${target}: the current pool retired at epoch ${r.retiringEpoch}.`
        : `Move to ${target}: the current pool is retired.`;
    case "retiring":
      return `Move to ${target}: the current pool is retiring at epoch ${r.retiringEpoch}.`;
    case "invalid_metrics":
      return `Move to ${target}: the current pool has invalid metrics.`;
    case "saturated":
      return `Move to ${target}: the current pool is saturated (${pct(r.saturation)} >= ${pct(r.maxSaturation)}).`;
    case "pledge_not_met":
      return `Move to ${target}: the current pool did not meet its declared pledge (${r.pledge} lovelace).`;
    case "no_blocks":
      if (r.epochsWithoutBlocks === r.liveEpochs) {
        const span = r.liveEpochs === 1 ? "last epoch" : `last ${r.liveEpochs} epochs`;
        return `Move to ${target}: the current pool made no blocks in the ${span}.`;
      }
      return `Move to ${target}: the current pool made no blocks in ${r.epochsWithoutBlocks} of the last ${r.liveEpochs} epochs.`;
    case "better_return":
      return `Move to ${target}: return ${pct(r.bestReturn)} beats current ${pct(r.currentReturn)}.`;
  }
}

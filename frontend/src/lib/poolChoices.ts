import type { Pool, PoolGroup } from '../api/types'
import { annualisedReturn } from './format'

export const isAutomaticGroup = (group: PoolGroup) => group.id.trim().toLowerCase() === 'core'

export function defaultGroup(groups: readonly PoolGroup[]): PoolGroup | undefined {
  return groups.find(isAutomaticGroup) ?? (groups.length === 1 ? groups[0] : undefined)
}

/** Match the optimizer: pick the highest finite return, retaining the first eligible pool on a tie. */
export function startPool(group: PoolGroup): Pool | undefined {
  let best: Pool | undefined
  let bestReturn = -Infinity
  for (const pool of group.pools) {
    if (pool.health !== 'healthy' || pool.producing === false) continue
    const score = annualisedReturn(pool)
    if (score !== null && score > bestReturn) {
      best = pool
      bestReturn = score
    }
  }
  return best
}

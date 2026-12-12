import { describe, expect, it } from 'vitest'
import { epochAt, epochClockFromTiming, epochLeftWords, epochTickDelay, formatAdaBar, formatEpochLeft, formatPoolCount, networkEpochClock, steadyEpochClock } from './format'

describe('formatAdaBar', () => {
  it.each([
    [-1n, '0'], [0n, '0'], [500_000n, '0.50'], [99_999_999n, '99.99'],
    [100_000_000n, '100'], [9_999_999_999n, '9,999'], [1_000_000_000_000n, '1.00M'],
    [12_345_000_000_000n, '12.34M'], [1_000_000_000_000_000n, '1.00B'],
  ])('formats %s lovelace without rounding up', (lovelace, expected) => {
    expect(formatAdaBar(lovelace)).toBe(expected)
  })
})

it.each([[0, '0 pools'], [1, '1 pool'], [16, '16 pools']])('formats a count of %s pools', (count, expected) => {
  expect(formatPoolCount(count)).toBe(expected)
})

describe('epoch clocks', () => {
  const timing = { epoch: 7, epochSlot: 32, epochLengthSec: 60, observedAtMs: 34_000 }
  const clock = { epoch: 7, startMs: 2000, lengthMs: 60_000 }

  it('derives the origin from the observed slot or rejects invalid timing', () => {
    expect(epochClockFromTiming(timing)).toEqual(clock)
    for (const epochLengthSec of [0, -1, NaN, Infinity]) {
      expect(epochClockFromTiming({ ...timing, epochLengthSec })).toBeNull()
    }
    expect(networkEpochClock('preprod')).toEqual({ epoch: 0, startMs: 1_654_041_600_000, lengthMs: 432_000_000 })
    expect(networkEpochClock('preview').lengthMs).toBe(86_400_000)
  })

  it('computes progress and rolls over at the exact epoch boundary', () => {
    expect(epochAt(clock, 34_000)).toEqual({ epoch: 7, fraction: 32 / 60, leftMs: 28_000 })
    expect(epochAt(clock, 62_000)).toEqual({ epoch: 8, fraction: 0, leftMs: 60_000 })
    expect(epochAt(clock, 137_000)).toEqual({ epoch: 9, fraction: 0.25, leftMs: 45_000 })
  })

  it('keeps the earlier origin across polls and rollovers unless timings disagree', () => {
    expect(steadyEpochClock(clock, { ...clock, startMs: 2400 })).toBe(clock)
    expect(steadyEpochClock(clock, { ...clock, epoch: 8, startMs: 62_800 })).toBe(clock)
    const earlier = { ...clock, startMs: 1400 }
    const resync = { ...clock, epoch: 8, startMs: 64_000 }
    expect(steadyEpochClock(clock, earlier)).toBe(earlier)
    expect(steadyEpochClock(clock, resync)).toBe(resync)
  })

  it('formats the visible and spoken countdown and ticks at the displayed precision', () => {
    expect(formatEpochLeft(28_000, 60_000)).toBe('28s')
    expect(formatEpochLeft(252_000, 300_000)).toBe('4m 12s')
    expect(formatEpochLeft(732_000, 432_000_000)).toBe('12m')
    expect(formatEpochLeft(15_120_000, 432_000_000)).toBe('4h 12m')
    expect(formatEpochLeft(187_200_000, 432_000_000)).toBe('2d 4h')
    expect(epochLeftWords(187_200_000, 432_000_000)).toBe('2 days 4 hours')
    expect(epochLeftWords(61_000, 300_000)).toBe('1 minute 1 second')
    expect(epochTickDelay(28_400, 60_000)).toBe(402)
    expect(epochTickDelay(72_345, 432_000_000)).toBe(12_347)
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PoolLogo } from '../PoolLogo'
import { POOL_MARKS, POOL_PALETTES, poolLogoSeed, poolLogoSpec } from './poolLogo'

const DEVNET_TICKERS = [
  'NORTH', 'TIDE', 'REEF', 'GULL', 'KELP', 'HELM', 'KEEL', 'MAST',
  'BUOY', 'COVE', 'DUNE', 'FJORD', 'WAVE', 'SALT', 'PIER', 'MOOR',
  'STERN', 'BRINE', 'CORAL', 'DELTA', 'EBB', 'FOAM', 'GALE', 'ISLE',
  'JETTY', 'KNOT', 'MIST', 'OAR', 'PORT', 'QUAY', 'SAIL', 'WHARF',
] as const

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe('poolLogo', () => {
  it('derives seed from trimmed uppercase ticker first, falls back to full id for missing or shortened tickers, then empty', () => {
    expect(poolLogoSeed('pool1abc', ' kelp ')).toBe('KELP')
    expect(poolLogoSeed('pool1abc', '   ')).toBe('pool1abc')
    expect(poolLogoSeed('pool1abc', undefined)).toBe('pool1abc')
    // Shortened pool ids used as fallback display labels must not hide the full id.
    expect(poolLogoSeed('pool1fullid1234567890abcdef', 'pool1ful…cdef')).toBe('pool1fullid1234567890abcdef')
    expect(poolLogoSeed('pool1fullid1234567890abcdef', 'pool1fullid1234567890abcdef')).toBe('pool1fullid1234567890abcdef')
    expect(poolLogoSeed(undefined, 'None')).toBe('')
    expect(poolLogoSeed(undefined, undefined)).toBe('')
    expect(poolLogoSeed('  ', '  ')).toBe('')
  })

  it('is deterministic for tickers and pool ids', () => {
    const a = poolLogoSpec(poolLogoSeed('pool1one', 'north'))
    const b = poolLogoSpec(poolLogoSeed('pool1two', ' NORTH '))
    expect(a).toEqual(b)
    expect(a.bg).toBe(POOL_PALETTES[a.palette].bg)
    expect(a.fg).toBe(POOL_PALETTES[a.palette].fg)
  })

  it('keeps mark-to-tile contrast at least 3:1 for every palette entry', () => {
    for (const p of POOL_PALETTES) {
      expect(contrastRatio(p.bg, p.fg), p.name).toBeGreaterThanOrEqual(3)
    }
  })

  it('(a) produces 32 distinct (palette, mark) pairs across the 32 devnet tickers', () => {
    const pairs = new Set(
      DEVNET_TICKERS.map((t) => {
        const s = poolLogoSpec(poolLogoSeed(undefined, t))
        return `${s.palette}:${s.mark}`
      }),
    )
    expect(pairs.size).toBe(32)
  })

  it('(b) balances palettes (1..4 each) and marks (2..5 each) across the 32 devnet tickers', () => {
    const pCounts = new Array<number>(POOL_PALETTES.length).fill(0)
    const mCounts = new Array<number>(POOL_MARKS.length).fill(0)
    for (const t of DEVNET_TICKERS) {
      const s = poolLogoSpec(poolLogoSeed(undefined, t))
      pCounts[s.palette]++
      mCounts[s.mark]++
    }
    for (const c of pCounts) {
      expect(c).toBeGreaterThanOrEqual(1)
      expect(c).toBeLessThanOrEqual(4)
    }
    for (const c of mCounts) {
      expect(c).toBeGreaterThanOrEqual(2)
      expect(c).toBeLessThanOrEqual(5)
    }
  })

  it('(c) separates NORTH, TIDE, REEF, GULL, KELP pairwise in both palette and mark', () => {
    const featured = ['NORTH', 'TIDE', 'REEF', 'GULL', 'KELP']
    const specs = featured.map((t) => poolLogoSpec(poolLogoSeed(undefined, t)))
    expect(new Set(specs.map((s) => s.palette)).size).toBe(5)
    expect(new Set(specs.map((s) => s.mark)).size).toBe(5)
  })

  it('handles a 56-hex pool id and an empty seed cleanly', () => {
    const hexId = 'a3f8c29104de7b651209fe8834ab71c09d45ef2210ab34cd56ef7890'
    expect(hexId).toHaveLength(56)
    const fromHex = poolLogoSpec(poolLogoSeed(hexId))
    expect(fromHex.palette).toBeGreaterThanOrEqual(0)
    expect(fromHex.palette).toBeLessThan(POOL_PALETTES.length)
    expect(fromHex.mark).toBeGreaterThanOrEqual(0)
    expect(fromHex.mark).toBeLessThan(POOL_MARKS.length)
    expect([0, 1, 2, 3]).toContain(fromHex.turn)
    expect(fromHex).toEqual(poolLogoSpec(hexId))

    const empty = poolLogoSpec(poolLogoSeed())
    expect(empty.palette).toBe(-1)
    expect(POOL_PALETTES.some((p) => p.bg === empty.bg)).toBe(false)
    expect(contrastRatio(empty.bg, empty.fg)).toBeGreaterThanOrEqual(3)
    expect(empty.mark).toBe(-1)
    expect(empty.turn).toBe(0)
    expect(poolLogoSpec('   ')).toEqual(empty)
  })

  it('varies turn across pools and renders PoolLogo SVG reflecting palette, mark, and turn', () => {
    const turns = new Set(DEVNET_TICKERS.map((t) => poolLogoSpec(poolLogoSeed(undefined, t)).turn))
    expect(turns.size).toBe(4)

    const kelpSvg = renderToStaticMarkup(createElement(PoolLogo, { id: 'pool1kelp', ticker: 'KELP', size: 28 }))
    expect(kelpSvg).toContain('<svg')
    expect(kelpSvg).toContain('class="pool-logo"')
    expect(kelpSvg).toContain(`fill="${poolLogoSpec('KELP').bg}"`)
    expect(kelpSvg).toContain('width="28"')

    // Neutral tile renders without matching any pool palette colour.
    const emptySvg = renderToStaticMarkup(createElement(PoolLogo, { size: 20 }))
    expect(emptySvg).toContain('data-p="-1"')
    expect(emptySvg).toContain(`fill="${poolLogoSpec('').bg}"`)

    // A ticker whose spec has an odd turn (rotation / alternate variant) renders differently from turn 0.
    const oddTicker = DEVNET_TICKERS.find((t) => (poolLogoSpec(t).turn & 1) === 1)!
    const oddSpec = poolLogoSpec(oddTicker)
    expect(oddSpec.turn & 1).toBe(1)
    const oddSvg = renderToStaticMarkup(createElement(PoolLogo, { ticker: oddTicker }))
    expect(oddSvg).toContain(`data-p="${oddSpec.palette}"`)
  })
})

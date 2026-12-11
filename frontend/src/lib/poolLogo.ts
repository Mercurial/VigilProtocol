// Deterministic procedural logo specification for stake pools.

export interface PoolPalette {
  readonly name: string
  readonly bg: string
  readonly fg: string
}

export const POOL_PALETTES: readonly PoolPalette[] = [
  { name: 'azure', bg: '#2F6FE4', fg: '#DCE9FF' },
  { name: 'cyan', bg: '#1596B8', fg: '#D6F6FF' },
  { name: 'teal', bg: '#12917F', fg: '#D2FBF1' },
  { name: 'lime', bg: '#6E8F1E', fg: '#F0FACC' },
  { name: 'amber', bg: '#B4740E', fg: '#FFF3D6' },
  { name: 'coral', bg: '#D45430', fg: '#FFE7DE' },
  { name: 'rose', bg: '#D8477B', fg: '#FFE0EC' },
  { name: 'orchid', bg: '#B14BC9', fg: '#F7E1FF' },
  { name: 'violet', bg: '#7A5AF0', fg: '#E8E2FF' },
  { name: 'indigo', bg: '#4B56D8', fg: '#E0E4FF' },
  { name: 'steel', bg: '#51688F', fg: '#E4ECFA' },
  { name: 'sand', bg: '#927144', fg: '#FFF6E6' },
] as const

export const POOL_MARKS = [
  'ring',
  'wave',
  'sail',
  'star',
  'bars',
  'crescent',
  'diamond',
  'chevron',
  'horizon',
  'dots',
] as const

export type PoolMarkName = (typeof POOL_MARKS)[number]

export interface PoolLogoSpec {
  palette: number
  mark: number
  turn: 0 | 1 | 2 | 3
  bg: string
  fg: string
  facet: string
}

export const POOL_LOGO_SALT = 'vigil-361528:'

const NEUTRAL_TILE = { bg: '#3B4559', fg: '#C8D3E6' } as const
const FACET_COLOR = 'rgba(0,0,0,0.14)'

function fnv1a32(input: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Prefer upper-cased trimmed ticker so the same pool name matches across chains and landing;
 * fall back to the full pool id when there is no real ticker (ignoring shortened `pool1…` labels).
 */
export function poolLogoSeed(id?: string, ticker?: string): string {
  const t = ticker?.trim()
  if (t && !t.includes('…') && !/^pool1/i.test(t) && t.toLowerCase() !== 'none') {
    return t.toUpperCase()
  }
  return id?.trim() ?? ''
}

/** Deterministic visual parameters for a pool tile. Empty seed yields a neutral tile outside the 12 pool colours. */
export function poolLogoSpec(seed: string): PoolLogoSpec {
  const clean = seed.trim()
  if (!clean) {
    return {
      palette: -1,
      mark: -1,
      turn: 0,
      bg: NEUTRAL_TILE.bg,
      fg: NEUTRAL_TILE.fg,
      facet: FACET_COLOR,
    }
  }
  const h = fnv1a32(POOL_LOGO_SALT + clean)
  const palette = h % POOL_PALETTES.length
  const mark = (h >>> 8) % POOL_MARKS.length
  const turn = ((h >>> 16) % 4) as 0 | 1 | 2 | 3
  const p = POOL_PALETTES[palette]
  return {
    palette,
    mark,
    turn,
    bg: p.bg,
    fg: p.fg,
    facet: FACET_COLOR,
  }
}

// Deterministic inline SVG emblem for a stake pool. No defs, gradients, clipPaths, or ids.
import { poolLogoSeed, poolLogoSpec } from './lib/poolLogo'

// Bottom-right diagonal shade of the rx=9 rounded tile; preserves top-left lighting without washing out light marks.
const FACET_PATH = 'M29.36 2.64A9 9 0 0 1 32 9V23A9 9 0 0 1 23 32H9A9 9 0 0 1 2.64 29.36Z'
const FLIP_X = 'translate(32 0) scale(-1 1)'
const circlePath = (x: number, y: number, r: number) =>
  `M${x} ${y - r}a${r} ${r} 0 1 0 0 ${r * 2} ${r} ${r} 0 1 0 0 ${-r * 2}`
const NEUTRAL_DOT = circlePath(16, 16, 3.4)

type Glyph = readonly [fill: string, stroke: string, width?: number, xform?: string]
type MarkEntry = (turn: 0 | 1 | 2 | 3) => Glyph

const STAR = 'M16 6.8L18.4 13.6L25.2 16L18.4 18.4L16 25.2L13.6 18.4L6.8 16L13.6 13.6Z'
const DOTS = circlePath(16, 10, 2.9) + circlePath(21.2, 19, 2.9) + circlePath(10.8, 19, 2.9)

// Compact path table for the 10 marks; turns avoid accidental UI meanings (no 45deg X star, no downward caret).
const MARK_PATHS: readonly MarkEntry[] = [
  // 0: ring (plain or with centre dot)
  (t) => (t & 1 ? [circlePath(16, 16, 2.7), circlePath(16, 16, 7.4), 2.6] : ['', circlePath(16, 16, 7.2), 3]),
  // 1: wave
  (t) => ['', 'M7 12.5Q11.5 8 16 12.5T25 12.5M7 19.5Q11.5 15 16 19.5T25 19.5', 2.7, t & 1 ? FLIP_X : undefined],
  // 2: sail
  (t) => ['M12.5 8.2L23.5 19.5H12.5Z', 'M12.5 8V24M9 24H23', 2.6, t & 1 ? FLIP_X : undefined],
  // 3: compass star (upright 4-point or 8-point sparkle; never rotated 45deg)
  (t) => (t & 1 ? [STAR, 'M10.8 10.8L21.2 21.2M21.2 10.8L10.8 21.2', 2.1] : [STAR, '']),
  // 4: bars (ascending or symmetric beacon)
  (t) => ['', t & 1 ? 'M9.5 22.3V15.7M16 22.3V9.7M22.5 22.3V15.7' : 'M9.5 22.3V18.7M16 22.3V14.2M22.5 22.3V9.7', 3.4],
  // 5: crescent
  (t) => ['M22.4 8.75A8.5 8.5 0 1 0 22.4 23.25A7.3 7.3 0 1 1 22.4 8.75Z', '', 0, `rotate(${-25 + t * 90} 16 16)`],
  // 6: diamond (hollow or with inner core)
  (t) =>
    t & 1
      ? ['M16 13L19 16L16 19L13 16Z', 'M16 7.5L24.5 16L16 24.5L7.5 16Z', 2.6]
      : ['', 'M16 7.8L24.2 16L16 24.2L7.8 16Z', 2.8],
  // 7: double chevron (up or right only; never down or left)
  (t) => ['', 'M8.5 15.5L16 9L23.5 15.5M8.5 22.5L16 16L23.5 22.5', 2.7, t & 1 ? 'rotate(90 16 16)' : undefined],
  // 8: horizon (filled half-disc or open rising arch above sea line)
  (t) => (t & 1 ? ['', 'M9.5 17A6.5 6.5 0 0 1 22.5 17M7.8 21.4H24.2', 2.7] : ['M9.2 17A6.8 6.8 0 0 1 22.8 17Z', 'M7.8 21.4H24.2', 2.7]),
  // 9: three dots (upright or inverted equilateral triangle)
  (t) => [DOTS, '', 0, t & 1 ? 'rotate(180 16 16)' : undefined],
]

export interface PoolLogoProps {
  id?: string
  ticker?: string
  size?: number
  className?: string
  x?: number
  y?: number
}

export function PoolLogo({ id, ticker, size = 28, className, x, y }: PoolLogoProps) {
  const spec = poolLogoSpec(poolLogoSeed(id, ticker))
  const [fillD, strokeD, sw = 2.7, xform] = spec.mark >= 0 ? MARK_PATHS[spec.mark](spec.turn) : [NEUTRAL_DOT, '']
  return (
    <svg
      className={className ? `pool-logo ${className}` : 'pool-logo'}
      data-p={spec.palette}
      viewBox="0 0 32 32"
      width={size}
      height={size}
      x={x}
      y={y}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="9" fill={spec.bg} />
      <path d={FACET_PATH} fill={spec.facet} />
      {fillD && <path d={fillD} fill={spec.fg} transform={xform} />}
      {strokeD && (
        <path
          d={strokeD}
          fill="none"
          stroke={spec.fg}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeLinejoin="round"
          transform={xform}
        />
      )}
      <rect x="0.5" y="0.5" width="31" height="31" rx="8.5" fill="none" stroke="rgba(255,255,255,0.14)" />
    </svg>
  )
}

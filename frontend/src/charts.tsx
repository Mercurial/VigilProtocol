// Small SVG charts. Every mark is a figure from the API; nothing is decorative.
import { useId, useState } from 'react'
import type { ActivityItem, RewardEpoch } from './api/types'
import { formatAda, formatAdaTrim } from './lib/format'

/** Tiny bars for a short series, e.g. the last 6 epochs. */
export function Sparkbars({ values, w = 72, h = 28, label }: { values: number[]; w?: number; h?: number; label: string }) {
  const max = Math.max(...values, 1e-12)
  const gap = 3
  const bw = (w - gap * (values.length - 1)) / Math.max(values.length, 1)
  return (
    <svg className="sparkbars" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      {values.map((v, i) => {
        const bh = Math.max(v === 0 ? 1.5 : 2, (v / max) * h)
        return <rect key={i} x={i * (bw + gap)} y={h - bh} width={bw} height={bh} rx={1.5} className={v === 0 ? 'is-zero' : ''} />
      })}
    </svg>
  )
}

/** A line for a longer series, e.g. a pool's return over 20 epochs. Zero epochs show as a drop to the floor. */
export function Sparkline({ values, w = 96, h = 28, label }: { values: number[]; w?: number; h?: number; label: string }) {
  const gradId = useId()
  if (values.length < 2) return <svg width={w} height={h} role="img" aria-label={label} />
  const max = Math.max(...values, 1e-12)
  const pad = 2
  const x = (i: number) => pad + (i * (w - pad * 2)) / (values.length - 1)
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2)
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const area = `${x(0).toFixed(1)},${h} ${points} ${x(values.length - 1).toFixed(1)},${h}`
  return (
    <svg className="sparkline" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={h}>
          <stop className="sparkline-stop-top" offset="0%" />
          <stop className="sparkline-stop-bot" offset="100%" />
        </linearGradient>
      </defs>
      <polygon className="sparkline-area" points={area} fill={`url(#${gradId})`} />
      <polyline points={points} fill="none" />
      <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r={2} />
    </svg>
  )
}

const niceCeil = (ada: number) => {
  const steps = [0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 40, 50, 60, 80, 100, 150, 200, 300, 400, 500, 1000, 2000, 5000]
  return steps.find((s) => s >= ada) ?? Math.ceil(ada / 1000) * 1000
}

/**
 * Rewards per epoch, before the fee. A dashed line marks each epoch Vigil re-delegated;
 * bars earned by an earlier pool are dimmer than bars from the current one.
 */
export function RewardsChart({ history, activity, currentPool, height = 232 }: {
  history: RewardEpoch[]; activity: ActivityItem[]; currentPool: string; height?: number
}) {
  const [hover, setHover] = useState<number | null>(null)
  const gradId = useId()
  const W = 680, H = height, L = 44, R = 8, T = 24, B = 26
  const plotW = W - L - R, plotH = H - T - B
  const ada = history.map((r) => Number(r.lovelace) / 1e6)
  const top = niceCeil(Math.max(...ada, 0.01))
  const slot = plotW / history.length
  const bw = Math.min(22, slot * 0.62)
  const xOf = (i: number) => L + i * slot + slot / 2
  const yOf = (v: number) => T + plotH - (v / top) * plotH
  const ticks = [0, top / 2, top]
  const first = history[0]?.epoch ?? 0
  const moves = activity.filter((a) => a.epoch >= first && a.epoch <= first + history.length - 1)
  const shown = hover ?? history.length - 1
  const item = history[shown]

  return (
    <div className="rchart">
      <div className="rchart-read" aria-live="off">
        <span className="rchart-epoch">Epoch {item.epoch}{hover === null ? ' (latest)' : ''}</span>
        <span className="rchart-value">{formatAda(item.lovelace)} ADA</span>
        <span className="rchart-pool">earned in {item.pool}</span>
      </div>
      <svg className="rchart-svg" viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`Rewards per epoch, epochs ${first} to ${first + history.length - 1}`}
        onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent-hover)" />
            <stop offset="100%" stopColor="#3B7CE0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={L} x2={W - R} y1={yOf(t)} y2={yOf(t)} />
            <text className="axis" x={L - 8} y={yOf(t) + 4} textAnchor="end">{formatAdaTrim(BigInt(Math.round(t * 1e6)))}</text>
          </g>
        ))}
        {moves.map((m) => {
          const i = m.epoch - first
          return (
            <g key={m.txHash} className="move">
              <line x1={xOf(i)} x2={xOf(i)} y1={T - 18} y2={T + plotH} />
              <text x={xOf(i) + 6} y={T - 8}>{m.from} → {m.to}</text>
            </g>
          )
        })}
        {history.map((r, i) => {
          const v = ada[i]
          const h = v === 0 ? 2 : Math.max(2, (v / top) * plotH)
          const bx = xOf(i) - bw / 2
          const by = T + plotH - h
          const cr = v === 0 ? 1 : Math.min(3, bw / 2, h / 2)
          const d = `M${bx},${by + h}V${by + cr}Q${bx},${by} ${bx + cr},${by}H${bx + bw - cr}Q${bx + bw},${by} ${bx + bw},${by + cr}V${by + h}Z`
          const current = r.pool === currentPool
          return (
            <g key={r.epoch} onMouseEnter={() => setHover(i)}>
              <rect className="hit" x={L + i * slot} y={T} width={slot} height={plotH + B} />
              <path className={`bar${current ? '' : ' bar-past'}${v === 0 ? ' bar-zero' : ''}${hover === i ? ' is-hover' : ''}`}
                d={d} fill={current && v > 0 ? `url(#${gradId})` : undefined}>
                <title>{`Epoch ${r.epoch}: ${formatAda(r.lovelace)} ADA, ${r.pool}`}</title>
              </path>
              {(r.epoch % 5 === 0 || history.length <= 6) && (
                <text className="axis" x={xOf(i)} y={H - 8} textAnchor="middle">{r.epoch}</text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

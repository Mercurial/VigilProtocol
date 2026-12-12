import type { EpochTiming, Network, Pool } from '../api/types'
import { LOVELACE_PER_ADA } from './constants'

export function splitAda(lovelace: bigint) {
  const negative = lovelace < 0n
  const abs = negative ? -lovelace : lovelace
  return {
    negative,
    int: (abs / LOVELACE_PER_ADA).toLocaleString('en-US'),
    frac: (abs % LOVELACE_PER_ADA).toString().padStart(6, '0'),
  }
}

/** 12480251934n -> "12,480.251934" */
export function formatAda(lovelace: bigint): string {
  const { negative, int, frac } = splitAda(lovelace)
  return `${negative ? '−' : ''}${int}.${frac}`
}

/** Two decimals, rounded, for estimates: 12540545638n -> "12,540.55" */
export function formatAbout(lovelace: bigint): string {
  const cents = (lovelace + 5_000n) / 10_000n
  return `${(cents / 100n).toLocaleString('en-US')}.${(cents % 100n).toString().padStart(2, '0')}`
}

/** Exact amount with trailing zeros trimmed: 500000000n -> "500", 500500000n -> "500.5" */
export function formatAdaTrim(lovelace: bigint): string {
  const { negative, int, frac } = splitAda(lovelace)
  const f = frac.replace(/0+$/, '')
  return `${negative ? '−' : ''}${int}${f ? '.' + f : ''}`
}

/** Whole-ADA text for copy, e.g. 2000000n -> "2" */
export const wholeAda = (lovelace: bigint) => (lovelace / LOVELACE_PER_ADA).toString()

/** Value for an input field: no grouping separators. */
export function adaInputValue(lovelace: bigint): string {
  return `${lovelace / LOVELACE_PER_ADA}.${(lovelace % LOVELACE_PER_ADA).toString().padStart(6, '0')}`
}

/** "1,250.5" -> 1250500000n; null when it is not an ADA amount. */
export function parseAda(text: string): bigint | null {
  const t = text.replace(/[,\s]/g, '')
  if (!/^(\d+(\.\d{0,6})?|\.\d{1,6})$/.test(t)) return null
  const [i, f = ''] = t.split('.')
  return BigInt(i || '0') * LOVELACE_PER_ADA + BigInt((f + '000000').slice(0, 6))
}

export function truncateMiddle(s: string, head = 10, tail = 4): string {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`
}
export const shortHash = (hash: string) => truncateMiddle(hash, 4, 4)

export const EPOCH_DAYS = 5
export const DEFAULT_EPOCH_LENGTH_SEC = EPOCH_DAYS * 86_400
export const epochsToDays = (epochs: number) => epochs * EPOCH_DAYS

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function defaultEpochLengthSec(network: Network): number {
  return network === 'preview' ? 86_400 : DEFAULT_EPOCH_LENGTH_SEC
}

/** Format `epochs` as a plain human duration for the active epoch length (60s devnet, 1d preview, 5d preprod/mainnet). */
export function formatEpochDuration(epochs: number, epochLengthSec = DEFAULT_EPOCH_LENGTH_SEC): string {
  const totalSec = Math.max(0, Math.round(epochs * epochLengthSec))
  if (totalSec < 60) return plural(totalSec, 'second')
  if (totalSec < 3600) {
    const mins = totalSec / 60
    if (Number.isInteger(mins)) return plural(mins, 'minute')
    return `${mins.toFixed(1).replace(/\.0$/, '')} minutes`
  }
  if (totalSec < 86_400) {
    const hrs = Math.round(totalSec / 3600)
    return plural(hrs, 'hour')
  }
  const days = Math.round(totalSec / 86_400)
  return plural(days, 'day')
}

/** Format an epoch range like 3..4 epochs as "15 to 20 days" or "3 to 4 minutes". */
export function formatEpochRange(
  minEpochs: number,
  maxEpochs: number,
  epochLengthSec = DEFAULT_EPOCH_LENGTH_SEC,
): string {
  const minSec = Math.round(minEpochs * epochLengthSec)
  const maxSec = Math.round(maxEpochs * epochLengthSec)
  if (maxSec < 60) return `${minSec} to ${maxSec} seconds`
  if (maxSec < 3600) {
    const lo = Math.max(1, Math.round(minSec / 60))
    const hi = Math.max(lo, Math.round(maxSec / 60))
    return lo === hi ? `about ${plural(lo, 'minute')}` : `${lo} to ${hi} minutes`
  }
  const lo = Math.max(1, Math.round(minSec / 86_400))
  const hi = Math.max(lo, Math.round(maxSec / 86_400))
  return lo === hi ? plural(lo, 'day') : `${lo} to ${hi} days`
}

export function relativeTime(iso: string, now = Date.now()): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${plural(hours, 'hour')} ago`
  return `${plural(Math.round(hours / 24), 'day')} ago`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function formatDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

export const percent = (fraction: number) => Math.round(fraction * 100)

export const formatPoolCount = (count: number) => `${count} ${count === 1 ? 'pool' : 'pools'}`

export const networkName = (n: Network) => n.charAt(0).toUpperCase() + n.slice(1)
export const targetNetworkName = (network: Network, isDevnet?: boolean) => isDevnet ? 'Devnet' : networkName(network)

function explorerHost(network: Network = 'preprod'): string {
  if (network === 'mainnet') return 'cardanoscan.io'
  if (network === 'preview') return 'preview.cardanoscan.io'
  return 'preprod.cardanoscan.io'
}
export const explorerAddressUrl = (address: string, network: Network = 'preprod') =>
  `https://${explorerHost(network)}/address/${address}`
export const explorerTxUrl = (hash: string, network: Network = 'preprod') =>
  `https://${explorerHost(network)}/transaction/${hash}`

export function healthWord(pool: Pool | null): string {
  if (!pool) return 'Not delegated'
  if (pool.outsideGroup) return pool.id ? 'Not in this group' : 'Not delegated'
  return {
    healthy: 'Healthy',
    saturated: 'Saturated',
    retiring: 'Retiring',
    retired: 'Retired',
    ineligible: 'Ineligible',
  }[pool.health]
}

export function statusSentence(
  pool: Pool | null,
  currentEpoch: number,
  epochLengthSec = DEFAULT_EPOCH_LENGTH_SEC,
): string {
  if (!pool) return 'This wallet is not delegated, so it earns no rewards.'
  if (pool.outsideGroup) {
    return pool.id
      ? 'This pool is not in this group.'
      : 'This account is not delegated to a stake pool.'
  }
  const sat = percent(pool.saturation)
  const n = pool.retiringEpoch ?? currentEpoch
  switch (pool.health) {
    case 'healthy':
      return `Producing blocks, ${sat}% saturated. Nothing needs fixing today.`
    case 'saturated':
      return `${sat}% saturated. Pools above the saturation ceiling earn less per ADA staked.`
    case 'retiring': {
      const k = Math.max(0, n - currentEpoch)
      return `Retires in epoch ${n} (${plural(k, 'epoch')}, about ${formatEpochDuration(k, epochLengthSec)}). After that this stake earns nothing until it is re-delegated.`
    }
    case 'retired':
      return `Retired in epoch ${n}. This stake has earned nothing for ${plural(currentEpoch - n, 'epoch')}.`
    case 'ineligible':
      return pool.ineligibleReason
        ? `Not eligible for delegation: ${pool.ineligibleReason}.`
        : 'This pool is not currently eligible for delegation.'
  }
}

/** 45_500_000_000_000n -> "45.5M", 500_000_000_000n -> "500K", 340_000_000n -> "340" */
export function compactAda(lovelace: bigint): string {
  const ada = Number(lovelace / LOVELACE_PER_ADA)
  const trim = (x: number) => x.toFixed(1).replace(/\.0$/, '')
  if (ada >= 1_000_000) return `${trim(ada / 1_000_000)}M`
  if (ada >= 10_000) return `${trim(ada / 1_000)}K`
  return ada.toLocaleString('en-US')
}

/** 0.02 -> "2%", 0.015 -> "1.5%" */
export const marginText = (m: number) => `${(m * 100).toFixed(1).replace(/\.0$/, '')}%`

/** 0.00197 -> "0.20%" */
export const rateText = (r: number, digits = 2) => `${(r * 100).toFixed(digits)}%`

export const EPOCHS_PER_YEAR = 73

/** Mean annualised delegator return over recent completed epochs, matching `optimizer.ts` and the CLI. */
export function annualisedReturn(pool: Pool, n = 5, epochsPerYear = EPOCHS_PER_YEAR): number | null {
  if (pool.annualisedReturn !== undefined) {
    return Number.isFinite(pool.annualisedReturn) ? pool.annualisedReturn : null
  }
  const slice = pool.history.slice(-n)
  if (slice.length === 0) return null
  const meanPerEpoch = slice.reduce((s, e) => s + e.returnRate, 0) / slice.length
  const ann = meanPerEpoch * epochsPerYear
  return Number.isFinite(ann) ? ann : null
}

export function reportedBlocks(pool: Pool) {
  const latest = pool.history.at(-1)
  return { label: latest ? `Blocks · reported epoch ${latest.epoch}` : 'Blocks', value: latest?.blocks ?? '—' }
}

/** Compact, truncated ADA for the top bar. The full figure belongs in the title. */
export function formatAdaBar(lovelace: bigint): string {
  if (lovelace <= 0n) return '0'
  const fixed = (hundredths: bigint) => `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`
  const ada = lovelace / LOVELACE_PER_ADA
  if (ada >= 1_000_000_000n) return `${fixed(lovelace / 10_000_000_000_000n)}B`
  if (ada >= 1_000_000n) return `${fixed(lovelace / 10_000_000_000n)}M`
  if (ada >= 100n) return ada.toLocaleString('en-US')
  return fixed(lovelace / 10_000n)
}

export interface EpochClock { epoch: number; startMs: number; lengthMs: number }

export function epochClockFromTiming(t: EpochTiming): EpochClock | null {
  const lengthMs = t.epochLengthSec * 1000
  return Number.isFinite(lengthMs) && lengthMs > 0
    ? { epoch: t.epoch, startMs: t.observedAtMs - t.epochSlot * 1000, lengthMs }
    : null
}

export function networkEpochClock(network: Network): EpochClock {
  const genesis = { mainnet: 1506203091, preprod: 1654041600, preview: 1666656000 }[network]
  return { epoch: 0, startMs: genesis * 1000, lengthMs: (network === 'preview' ? 86_400 : DEFAULT_EPOCH_LENGTH_SEC) * 1000 }
}

export function epochAt(clock: EpochClock, nowMs: number) {
  const elapsed = Math.max(0, nowMs - clock.startMs)
  const offset = elapsed % clock.lengthMs
  return {
    epoch: clock.epoch + Math.floor(elapsed / clock.lengthMs),
    fraction: offset / clock.lengthMs,
    leftMs: clock.lengthMs - offset,
  }
}

/** Health reads can disagree by a slot. Compare the origins even across an epoch boundary. */
export function steadyEpochClock(prev: EpochClock | null | undefined, next: EpochClock, tol = 1500): EpochClock {
  if (!prev || prev.lengthMs !== next.lengthMs) return next
  const origin = prev.startMs + (next.epoch - prev.epoch) * prev.lengthMs
  return Math.abs(origin - next.startMs) <= tol && origin <= next.startMs ? prev : next
}

function epochLeftParts(leftMs: number, lengthMs: number): [number, 'day' | 'hour' | 'minute' | 'second'][] {
  const s = Math.max(0, Math.ceil(leftMs / 1000))
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  const units: ReturnType<typeof epochLeftParts> = h >= 24 ? [[Math.floor(h / 24), 'day'], [h % 24, 'hour']]
    : h >= 1 ? [[h, 'hour'], [m % 60, 'minute']]
    : lengthMs <= 3_600_000 ? [[m, 'minute'], [s % 60, 'second']]
    : m >= 1 ? [[m, 'minute']] : [[s, 'second']]
  const nonZero = units.filter(([n]) => n > 0)
  return nonZero.length ? nonZero : [[0, 'second']]
}

export function formatEpochLeft(leftMs: number, lengthMs: number): string {
  return epochLeftParts(leftMs, lengthMs).map(([n, unit]) => `${n}${unit[0]}`).join(' ')
}

export function epochLeftWords(leftMs: number, lengthMs: number): string {
  return epochLeftParts(leftMs, lengthMs).map(([n, unit]) => `${n} ${unit}${n === 1 ? '' : 's'}`).join(' ')
}

export function epochTickDelay(leftMs: number, lengthMs: number): number {
  const step = lengthMs <= 3_600_000 || leftMs < 60_000 ? 1000 : 60_000
  return Math.max(16, (leftMs % step || step) + 2)
}

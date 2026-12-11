import type { Network, Pool } from '../api/types'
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

/** Format `epochs` as a plain human duration for the active epoch length (30s devnet, 1d preview, 5d preprod/mainnet). */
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

/** Format an epoch range like 2..3 epochs as "10 to 15 days" or "1 to 2 minutes". */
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

export const networkName = (n: Network) => n.charAt(0).toUpperCase() + n.slice(1)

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
export const lastEpochBlocks = (pool: Pool) => pool.history[pool.history.length - 1]?.blocks ?? 0

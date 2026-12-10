// Runtime mode selection: Live is the default; Demo is explicit via `?demo` or `?s=`.
import type { TxKind } from './types'

export type AppMode = 'live' | 'demo'
export type ForcedTxStep = 'review' | 'signing' | 'pending' | 'confirmed' | 'rejected'
export type ForcedDialog =
  | { kind: 'connect' }
  | { kind: TxKind; step?: ForcedTxStep }

const TX_KINDS: readonly TxKind[] = ['open', 'deposit', 'withdraw', 'reclaim', 'close']

export function getAppMode(search: string = typeof window !== 'undefined' ? window.location.search : ''): AppMode {
  const q = new URLSearchParams(search)
  return q.has('demo') || q.has('s') ? 'demo' : 'live'
}

/** Parse ?dialog=…&step=… overrides. Active in demo mode only; live mode ignores them completely. */
export function parseForcedDialog(search: string, isDemo: boolean): ForcedDialog | null {
  if (!isDemo) return null
  const q = new URLSearchParams(search)
  const raw = q.get('dialog')
  if (raw === 'connect') return { kind: 'connect' }
  if (!raw || !TX_KINDS.includes(raw as TxKind)) return null
  const kind = raw as TxKind
  const step =
    (q.get('step') as ForcedTxStep | null) ??
    (kind === 'deposit' || kind === 'reclaim' ? 'review' : undefined)
  return { kind, step }
}

export const DEMO_HREF = '/app?demo'
export const LIVE_HREF = '/app'

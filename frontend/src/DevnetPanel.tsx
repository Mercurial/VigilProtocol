import { useEffect, useRef, useState } from 'react'
import type { Pool, PoolGroup, SimPoolState } from './api/types'
import { PoolLogo } from './PoolLogo'
import { Button, IconClose } from './ui'

const STORAGE_KEY = 'vigil.devtools.v1'
const INCIDENTS = [
  { label: 'Stop blocks', state: 'stopped', result: 'shows no blocks' },
  { label: 'Retire', state: 'retiring', result: 'retiring' },
  { label: 'Saturate', state: 'saturated', result: 'saturated' },
  { label: 'Reset', state: 'healthy', result: 'reset' },
] as const

interface DevnetPanelProps {
  groups: readonly PoolGroup[]
  currentPool?: Pool
  producingTickers?: readonly string[]
  onSetPoolState?: (poolId: string, state: SimPoolState) => Promise<void>
  onTopUp?: () => Promise<void>
  dialogOpen?: boolean
}

function rememberedOpen() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'open'
  } catch {
    return false
  }
}

function rememberChoice(open: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, open ? 'open' : 'collapsed')
  } catch {
    // The panel still works when browser storage is unavailable.
  }
}

export function DevnetPanel({
  groups, currentPool, producingTickers, onSetPoolState, onTopUp, dialogOpen,
}: DevnetPanelProps) {
  const [open, setOpen] = useState(rememberedOpen)
  const [choice, setChoice] = useState<string>()
  const [busy, setBusy] = useState<SimPoolState | 'top-up'>()
  const [result, setResult] = useState<{ text: string; error?: boolean }>()
  const tab = useRef<HTMLButtonElement>(null)

  const canSimulate = (pool: Pool) => !pool.outsideGroup
    && (pool.producing ?? (producingTickers ? producingTickers.includes(pool.ticker) : true))
  const byId = new Map<string, Pool>()
  for (const { pools } of groups) {
    for (const p of pools) {
      if (canSimulate(p)) byId.set(p.id, p)
    }
  }
  // The empty id is the account API's placeholder for an undelegated account.
  if (currentPool?.id && !byId.has(currentPool.id)) byId.set(currentPool.id, currentPool)
  const pools = [...byId.values()]
  const selected = (choice ? byId.get(choice) : undefined) ?? (currentPool?.id ? byId.get(currentPool.id) : pools[0])
  // Keep the current pool visible for context, without offering incidents for an idle pool.
  const incidentPool = selected && canSimulate(selected) ? selected : undefined

  function close() {
    rememberChoice(false)
    setOpen(false)
    tab.current?.focus()
  }

  useEffect(() => {
    if (!open || dialogOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, dialogOpen])

  async function run(action: NonNullable<typeof busy>, request: () => Promise<void>, text: string) {
    setBusy(action)
    setResult(undefined)
    try {
      await request()
      setResult({ text })
    } catch {
      setResult({ text: 'Could not reach the devnet.', error: true })
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div className="devtools" data-open={open} inert={dialogOpen}>
      <button ref={tab} type="button" className="devtools-tab" aria-expanded={open} aria-controls="devtools-panel"
        onClick={() => {
          if (open) close()
          else { rememberChoice(true); setOpen(true) }
        }}>
        Devnet tools
      </button>
      <section id="devtools-panel" role="region" aria-label="Devnet tools" aria-hidden={!open} inert={!open}
        aria-busy={Boolean(busy)} className="devtools-panel">
        <header className="devtools-head">
          <h2>Devnet tools</h2>
          <button type="button" className="iconbtn" aria-label="Close" onClick={close}><IconClose /></button>
        </header>
        <div role="radiogroup" aria-label="Pool" className="devtools-pools">
          {pools.map((p) => (
            <label key={p.id} className="devtools-pool">
              <input type="radio" name="devtools-pool" value={p.id} checked={selected?.id === p.id} onChange={() => setChoice(p.id)} />
              <PoolLogo id={p.id} ticker={p.ticker} size={22} />
              <span>{p.ticker}</span>
            </label>
          ))}
        </div>
        <div className="devtools-actions">
          {INCIDENTS.map(({ label, state, result }) => (
            <Button key={state} size="sm" disabled={Boolean(busy) || !incidentPool || !onSetPoolState} busy={busy === state}
              onClick={() => {
                if (incidentPool && onSetPoolState) void run(state, () => onSetPoolState(incidentPool.id, state), `${incidentPool.ticker} ${result}.`)
              }}>
              {label}
            </Button>
          ))}
        </div>
        <p className="devtools-result" role="status" data-error={Boolean(result?.error)}>{result?.text}</p>
        <div className="devtools-foot">
          <Button size="sm" block disabled={Boolean(busy) || !onTopUp} busy={busy === 'top-up'}
            onClick={() => { if (onTopUp) void run('top-up', onTopUp, '10,000 test ADA added.') }}>
            Top up 10,000 test ADA
          </Button>
          <p>Simulated: saturation, return estimates and these incidents. Stop blocks hides a pool&apos;s blocks from the last two epochs. Rewards come from the test chain.</p>
        </div>
      </section>
    </div>
  )
}

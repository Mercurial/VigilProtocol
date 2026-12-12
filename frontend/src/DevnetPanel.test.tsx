// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import type { Pool, PoolGroup, SimPoolState } from './api/types'
import AppShell from './AppShell'
import { DevnetPanel } from './DevnetPanel'

const KEY = 'vigil.devtools.v1'
function makePool(ticker: string, producing?: boolean): Pool {
  return { id: ticker.toLowerCase(), ticker, name: ticker, producing, health: 'healthy',
    saturation: 0, margin: 0, fixedCost: 0n, pledge: 0n, history: [] }
}
const NORTH = makePool('NORTH', true)
const KELP = makePool('KELP', true)
const SAND = makePool('SAND', false)
const WAVE = makePool('WAVE')
const groups: PoolGroup[] = [
  { id: '1', name: 'Core', rule: '', pools: [NORTH, KELP, SAND, WAVE] },
  { id: '2', name: 'Other', rule: '', pools: [NORTH] },
]

// The component only uses explicit roles, buttons and native labeled radios.
function byRole(scope: ParentNode, role: 'button' | 'radio' | 'radiogroup' | 'region' | 'status', name?: string) {
  const native = role === 'button' ? ', button' : role === 'radio' ? ', input[type="radio"]' : ''
  const found = [...scope.querySelectorAll<HTMLElement>(`[role="${role}"]${native}`)].find((node) => {
    if (node.closest('[aria-hidden="true"], [inert]')) return false
    const label = node.getAttribute('aria-label') ?? (node instanceof HTMLInputElement ? node.labels?.[0]?.textContent : node.textContent)
    return name === undefined || label?.trim() === name
  })
  if (!found) throw new Error(`No ${role} named ${name ?? '(any)'}`)
  return found
}

let root: Root
let host: HTMLElement
const render = (props: Partial<ComponentProps<typeof DevnetPanel>> = {}) =>
  act(() => root.render(<DevnetPanel groups={groups} {...props} />))
const renderOpen = (props: Partial<ComponentProps<typeof DevnetPanel>> = {}) => {
  localStorage.setItem(KEY, 'open')
  render(props)
}
const tab = () => byRole(host, 'button', 'Devnet tools')
const panel = () => byRole(host, 'region', 'Devnet tools')
const picker = () => byRole(panel(), 'radiogroup', 'Pool')
const button = (label: string) => byRole(panel(), 'button', label) as HTMLButtonElement
const radio = (ticker: string) => byRole(picker(), 'radio', ticker) as HTMLInputElement
const status = () => byRole(panel(), 'status')
const click = (el: HTMLElement) => act(async () => { el.click() })

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('Devnet tools', () => {
  it('starts collapsed and shows the named controls and current pool once opened', async () => {
    render({ currentPool: SAND, producingTickers: ['SAND', 'WAVE'] })
    expect(tab().getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('#devtools-panel')?.hasAttribute('inert')).toBe(true)
    expect(localStorage.getItem(KEY)).toBeNull()
    await click(tab())
    expect(tab().getAttribute('aria-expanded')).toBe('true')
    expect(localStorage.getItem(KEY)).toBe('open')
    expect(tab().getAttribute('aria-controls')).toBe(panel().id)
    expect(panel().id).toBe('devtools-panel')
    expect(radio('SAND').checked).toBe(true)
    expect(radio('NORTH').checked).toBe(false)
    expect(radio('WAVE').checked).toBe(false)
    expect(picker().querySelectorAll('input')).toHaveLength(4)
    for (const label of ['Close', 'Stop blocks', 'Retire', 'Saturate', 'Reset', 'Top up 10,000 test ADA']) {
      expect(button(label)).toBeTruthy()
    }
    expect(status().textContent).toBe('')
    expect(panel().textContent).toContain("Simulated: saturation, return estimates and these incidents. Stop blocks hides a pool's blocks from the last two epochs. Rewards come from the test chain.")
  })

  it('offers incidents only for producing pools, even when the current pool is idle', async () => {
    const onSetPoolState = vi.fn(async () => {})
    renderOpen({ currentPool: SAND, onSetPoolState })
    expect(radio('SAND').checked).toBe(true)
    expect(button('Stop blocks').disabled).toBe(true)
    await click(button('Stop blocks'))
    expect(onSetPoolState).not.toHaveBeenCalled()
    await click(radio('NORTH'))
    expect(button('Stop blocks').disabled).toBe(false)
    await click(button('Stop blocks'))
    expect(onSetPoolState).toHaveBeenCalledExactlyOnceWith(NORTH.id, 'stopped')
  })

  it('adds a current pool outside the loaded groups and follows a late-arriving account until the user chooses', async () => {
    const outside = makePool('OUTSIDE', false)
    renderOpen({ producingTickers: ['SAND', 'WAVE'] })
    expect(radio('NORTH').checked).toBe(true)
    expect(picker().querySelectorAll('input')).toHaveLength(3)
    render({ currentPool: outside, producingTickers: ['SAND', 'WAVE'] })
    expect(radio('OUTSIDE').checked).toBe(true)
    await click(radio('WAVE'))
    render({ currentPool: NORTH, producingTickers: ['SAND', 'WAVE'] })
    expect(radio('WAVE').checked).toBe(true)
  })

  it('falls back to all pools with no producing metadata or setup list', () => {
    const fallback = [{ ...groups[0], pools: [WAVE, makePool('SURF')] }]
    renderOpen({ groups: fallback })
    expect(radio('WAVE').checked).toBe(true)
    expect(radio('SURF').checked).toBe(false)
  })

  it.each([
    ['Stop blocks', 'stopped', 'shows no blocks'],
    ['Retire', 'retiring', 'retiring'],
    ['Saturate', 'saturated', 'saturated'],
    ['Reset', 'healthy', 'reset'],
  ] satisfies [string, SimPoolState, string][])('sends %s with the right pool and displays the result', async (label, state, result) => {
    const onSetPoolState = vi.fn(async () => {})
    renderOpen({ currentPool: NORTH, onSetPoolState })
    await click(button(label))
    expect(onSetPoolState).toHaveBeenCalledExactlyOnceWith(NORTH.id, state)
    expect(status().textContent).toBe(`NORTH ${result}.`)
    expect(localStorage.getItem(KEY)).toBe('open')
    expect(tab().getAttribute('aria-expanded')).toBe('true')
  })

  it('disables actions while pending and shows a failure without exposing request details', async () => {
    let fail!: (error: Error) => void
    const onSetPoolState = () => new Promise<void>((_, reject) => { fail = reject })
    renderOpen({ onSetPoolState })
    await click(button('Stop blocks'))
    expect(panel().getAttribute('aria-busy')).toBe('true')
    for (const label of ['Stop blocks', 'Retire', 'Saturate', 'Reset']) expect(button(label).disabled).toBe(true)
    await act(async () => fail(new Error('fixture 503')))
    expect(panel().getAttribute('aria-busy')).toBe('false')
    expect(button('Stop blocks').disabled).toBe(false)
    expect(status().textContent).toBe('Could not reach the devnet.')
    expect(status().getAttribute('data-error')).toBe('true')
  })

  it('reports a wallet top-up in the same status line', async () => {
    const onTopUp = vi.fn(async () => {})
    renderOpen({ onTopUp })
    await click(button('Top up 10,000 test ADA'))
    expect(onTopUp).toHaveBeenCalledTimes(1)
    expect(status().textContent).toBe('10,000 test ADA added.')
  })

  it('closes on Esc, returns focus to the tab and remembers being closed across mounts', async () => {
    renderOpen()
    radio('NORTH').focus()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
    expect(tab().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(tab())
    expect(host.querySelector('#devtools-panel')?.hasAttribute('inert')).toBe(true)
    expect(host.querySelector('#devtools-panel')?.getAttribute('aria-hidden')).toBe('true')
    expect(localStorage.getItem(KEY)).toBe('collapsed')
    act(() => root.render(null))
    render()
    expect(tab().getAttribute('aria-expanded')).toBe('false')
    await click(tab())
    expect(tab().getAttribute('aria-expanded')).toBe('true')
    expect(localStorage.getItem(KEY)).toBe('open')
    act(() => root.render(null))
    render()
    expect(tab().getAttribute('aria-expanded')).toBe('true')
    await click(tab())
    expect(localStorage.getItem(KEY)).toBe('collapsed')
  })

  it('supports the browser helper’s expand → check ticker → click action → read status flow', async () => {
    localStorage.setItem(KEY, 'collapsed')
    const onSetPoolState = vi.fn(async () => {})
    render({ currentPool: NORTH, onSetPoolState })
    const toggle = byRole(host, 'button', 'Devnet tools')
    if (toggle.getAttribute('aria-expanded') !== 'true') await click(toggle)
    const body = host.querySelector('#devtools-panel')!
    await click(byRole(byRole(body, 'radiogroup', 'Pool'), 'radio', 'KELP'))
    expect(radio('KELP').checked).toBe(true)
    await click(byRole(body, 'button', 'Stop blocks'))
    expect(byRole(body, 'status').textContent).toContain('KELP')
    expect(onSetPoolState).toHaveBeenCalledExactlyOnceWith(KELP.id, 'stopped')
  })

  it('does not mount the panel in AppShell off devnet', async () => {
    vi.spyOn(api, 'getSetupStatus').mockReturnValue({ network: 'preprod', deployed: false, hasProvider: false, providerLabel: null })
    vi.spyOn(api, 'getSession').mockResolvedValue(null)
    vi.spyOn(api, 'getGroups').mockResolvedValue([])
    await act(async () => root.render(<AppShell />))
    expect(host.querySelector('[aria-controls="devtools-panel"]')).toBeNull()
    expect(host.querySelector('#devtools-panel')).toBeNull()
  })
})

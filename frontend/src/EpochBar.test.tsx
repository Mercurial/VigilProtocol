// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EpochBar } from './EpochBar'

const clock = { epoch: 7, startMs: 2000, lengthMs: 60_000 }

describe('EpochBar', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    vi.setSystemTime(34_000)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('exposes timing, and remounts the fill and label as an epoch rolls over', () => {
    act(() => root.render(<EpochBar clock={clock} />))
    const bar = container.querySelector('[role="progressbar"]')!
    expect(bar.getAttribute('aria-label')).toBe('Epoch 7, 28 seconds left')
    expect(bar.getAttribute('aria-valuenow')).toBe('53')
    expect(bar.querySelector('.epochbar-phone-label')?.textContent).toBe('Epoch')
    expect(bar.querySelector('.epochbar-left')?.textContent).toBe('28s')
    const fill = bar.querySelector('.epochbar-fill')
    const number = bar.querySelector('.epochbar-number')
    act(() => vi.advanceTimersByTime(28_002))
    expect(bar.getAttribute('aria-label')).toBe('Epoch 8, 1 minute left')
    expect(bar.getAttribute('aria-valuenow')).toBe('0')
    expect(bar.querySelector('.epochbar-fill')).not.toBe(fill)
    expect(bar.querySelector('.epochbar-number.epochbar-rollover')).not.toBeNull()
    expect(bar.querySelector('.epochbar-number')).not.toBe(number)
  })

  it('resynchronizes after visibility changes without a rollover pulse', () => {
    act(() => root.render(<EpochBar clock={clock} />))
    vi.setSystemTime(65_000)
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('Epoch 8, 57 seconds left')
    expect(container.querySelector('.epochbar-rollover')).toBeNull()
  })

  it('distinguishes loading from a known epoch with no timing', () => {
    act(() => root.render(<EpochBar clock={undefined} />))
    expect(container.querySelector('.epochbar-skeleton')?.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
    act(() => root.render(<EpochBar clock={null} epoch={7} />))
    expect(container.querySelector('.epochbar-unknown .epochbar-number')?.textContent).toBe('Epoch 7')
    expect(container.querySelector('.epochbar-unknown .epochbar-phone-label')?.textContent).toBe('Epoch')
    expect(container.querySelector('.epochbar-unknown .epochbar-phone-number')?.textContent).toBe('7')
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
  })
})

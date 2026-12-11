// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from './ui'

function Host() {
  const [open, setOpen] = useState(false)
  const [showOpener, setShowOpener] = useState(true)
  const close = () => setOpen(false)
  return (
    <main>
      <h1>Overview</h1>
      {showOpener && <button type="button" className="opener" onClick={() => setOpen(true)}>Open</button>}
      {open && <Dialog title="Review" onClose={close} footer={<>
        <button type="button" onClick={close}>Cancel</button>
        <button type="button" onClick={close}>Done</button>
      </>}>
        {/* Match amount dialogs, which can focus an input before the parent effect runs. */}
        <input aria-label="Amount" autoFocus />
        <button type="button" onClick={() => setShowOpener(false)}>Remove opener</button>
      </Dialog>}
    </main>
  )
}

describe('Dialog focus return', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const button = (label: string) => [...host.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === label,
  )!
  const open = async () => {
    await act(async () => root.render(<Host />))
    const opener = button('Open')
    await act(async () => { opener.focus(); opener.click() })
    expect(host.querySelector('.dialog')?.contains(document.activeElement)).toBe(true)
    return opener
  }
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

  it.each(['Escape', 'Close', 'Cancel', 'Done'])('returns focus after %s', async (action) => {
    const opener = await open()
    await act(async () => { if (action === 'Escape') escape(); else button(action).click() })
    expect(host.querySelector('.dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('focuses the main heading if the opener has been removed', async () => {
    const opener = await open()
    await act(async () => button('Remove opener').click())
    expect(opener.isConnected).toBe(false)
    await act(async () => { escape() })
    expect(host.querySelector('.dialog')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('main h1'))
    expect(host.querySelector('main h1')?.getAttribute('tabindex')).toBe('-1')
  })
})

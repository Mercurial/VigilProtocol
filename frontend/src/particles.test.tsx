// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Particles } from './particles'

interface MockCtx {
  clearRect: ReturnType<typeof vi.fn>
  setTransform: ReturnType<typeof vi.fn>
  beginPath: ReturnType<typeof vi.fn>
  arc: ReturnType<typeof vi.fn>
  fill: ReturnType<typeof vi.fn>
  fillStyle: string
  globalAlpha: number
}

function makeMockCtx(): MockCtx {
  return {
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillStyle: '',
    globalAlpha: 1,
  }
}

function mockMatchMedia(reduced: boolean) {
  return vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reduced : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
}

describe('Particles', () => {
  let host: HTMLDivElement
  let root: Root
  const origMatchMedia = window.matchMedia
  const origGetContext = HTMLCanvasElement.prototype.getContext
  const origRaf = window.requestAnimationFrame
  const origCancelRaf = window.cancelAnimationFrame

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    host.remove()
    window.matchMedia = origMatchMedia
    HTMLCanvasElement.prototype.getContext = origGetContext
    window.requestAnimationFrame = origRaf
    window.cancelAnimationFrame = origCancelRaf
    vi.restoreAllMocks()
  })

  it('draws 50 dots at 1440x900, 24 at 390x844, and 80 at 3840x2160', () => {
    window.matchMedia = mockMatchMedia(true)
    const cases: [number, number, number][] = [
      [1440, 900, 50],
      [390, 844, 24],
      [3840, 2160, 80],
    ]
    for (const [w, h, expected] of cases) {
      const ctx = makeMockCtx()
      HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as unknown as typeof origGetContext
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: w })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: h })

      const subHost = document.createElement('div')
      document.body.appendChild(subHost)
      const subRoot = createRoot(subHost)
      act(() => {
        subRoot.render(<Particles />)
      })
      expect(ctx.arc).toHaveBeenCalledTimes(expected)
      expect(ctx.fill).toHaveBeenCalledTimes(expected)
      act(() => {
        subRoot.unmount()
      })
      subHost.remove()
    }
  })

  it('renders and unmounts cleanly when canvas.getContext("2d") returns null', () => {
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as unknown as typeof origGetContext
    window.matchMedia = mockMatchMedia(false)
    const raf = vi.fn(() => 1)
    window.requestAnimationFrame = raf

    expect(() => {
      act(() => {
        root.render(<Particles />)
      })
    }).not.toThrow()

    const canvas = host.querySelector('canvas')
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect(raf).not.toHaveBeenCalled()

    expect(() => {
      act(() => {
        root.unmount()
      })
    }).not.toThrow()
  })

  it('draws once statically and requests no animation frame under prefers-reduced-motion: reduce', () => {
    const ctx = makeMockCtx()
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as unknown as typeof origGetContext
    window.matchMedia = mockMatchMedia(true)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })

    const raf = vi.fn(() => 42)
    const cancelRaf = vi.fn()
    window.requestAnimationFrame = raf
    window.cancelAnimationFrame = cancelRaf

    act(() => {
      root.render(<Particles />)
    })

    expect(raf).not.toHaveBeenCalled()
    expect(ctx.arc).toHaveBeenCalledTimes(50)
    expect(ctx.fill).toHaveBeenCalledTimes(50)
  })

  it('requests an animation frame without reduced motion and cancels it on unmount', () => {
    const ctx = makeMockCtx()
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as unknown as typeof origGetContext
    window.matchMedia = mockMatchMedia(false)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })

    const raf = vi.fn(() => 77)
    const cancelRaf = vi.fn()
    window.requestAnimationFrame = raf
    window.cancelAnimationFrame = cancelRaf

    act(() => {
      root.render(<Particles />)
    })

    expect(raf).toHaveBeenCalledTimes(1)
    expect(ctx.arc).toHaveBeenCalledTimes(24)

    act(() => {
      root.unmount()
    })

    expect(cancelRaf).toHaveBeenCalledWith(77)
  })

  it('draws 80 dots at 3840x2160 and stops/resumes on visibilitychange', () => {
    const ctx = makeMockCtx()
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as unknown as typeof origGetContext
    window.matchMedia = mockMatchMedia(false)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 3840 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 2160 })

    let nextId = 10
    const raf = vi.fn(() => ++nextId)
    const cancelRaf = vi.fn()
    window.requestAnimationFrame = raf
    window.cancelAnimationFrame = cancelRaf

    act(() => {
      root.render(<Particles />)
    })

    expect(ctx.arc).toHaveBeenCalledTimes(80)
    expect(raf).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(cancelRaf).toHaveBeenCalledWith(11)

    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(raf).toHaveBeenCalledTimes(2)
  })
})

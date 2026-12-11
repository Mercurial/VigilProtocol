import { useEffect, useRef } from 'react'

const MAX_DPR = 2
const MAX_DOTS = 80
const MIN_DOTS = 24
const AREA_PER_DOT = 26_000
const RESIZE_DEBOUNCE_MS = 120
const MAX_DT_SEC = 0.1
const TAU = Math.PI * 2

function particleCount(width: number, height: number): number {
  const n = Math.round((width * height) / AREA_PER_DOT)
  return Math.min(MAX_DOTS, Math.max(MIN_DOTS, n))
}

function readCssColor(name: string, fallback: string): string {
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return val || fallback
}

// Deterministic generator so resize redraws keep stable visual character without Math.random churn.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function Particles() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    // Flat typed arrays allocated once per mount; zero allocations inside the animation loop.
    const px = new Float32Array(MAX_DOTS)
    const py = new Float32Array(MAX_DOTS)
    const vx = new Float32Array(MAX_DOTS)
    const vy = new Float32Array(MAX_DOTS)
    const radius = new Float32Array(MAX_DOTS)
    const depth = new Float32Array(MAX_DOTS)
    const baseAlpha = new Float32Array(MAX_DOTS)
    const twinkleAmp = new Float32Array(MAX_DOTS)
    const twinkleOmega = new Float32Array(MAX_DOTS)
    const twinklePhase = new Float32Array(MAX_DOTS)

    let width = 0
    let height = 0
    let prevDpr = 0
    let count = 0
    let accentStart = 0
    let slateColor = '#7684A0'
    let accentColor = '#5294F0'
    let rafId = 0
    let lastTs = 0
    let elapsedSec = 0
    let resizeTimer: ReturnType<typeof setTimeout> | null = null

    const motionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null
    let reducedMotion = motionQuery?.matches ?? false

    const seedDots = (w: number, h: number) => {
      const nextCount = particleCount(w, h)
      const accentCount = Math.max(1, Math.round(nextCount / 8))
      accentStart = nextCount - accentCount
      count = nextCount

      const rand = mulberry32(0x76696769)
      for (let i = 0; i < count; i++) {
        const tier = rand() // smaller, dimmer dots get smaller depth
        px[i] = rand() * w
        py[i] = rand() * h
        const angle = rand() * TAU
        const speed = 4 + rand() * 10
        vx[i] = Math.cos(angle) * speed
        vy[i] = Math.sin(angle) * speed
        radius[i] = 0.6 + tier * 1.0
        depth[i] = 0.02 + tier * 0.06
        baseAlpha[i] = 0.15 + tier * 0.25
        // Peak-to-peak alpha shift is 2 * twinkleAmp <= 0.1 over 4 to 9 s.
        twinkleAmp[i] = 0.025 + rand() * 0.025
        twinkleOmega[i] = TAU / (4 + rand() * 5)
        twinklePhase[i] = rand() * TAU
      }
    }

    const draw = (tSec: number, dtSec: number) => {
      const scrollY = window.scrollY || 0
      ctx.clearRect(0, 0, width, height)

      for (let pass = 0; pass < 2; pass++) {
        const start = pass === 0 ? 0 : accentStart
        const end = pass === 0 ? accentStart : count
        ctx.fillStyle = pass === 0 ? slateColor : accentColor

        for (let i = start; i < end; i++) {
          const r = radius[i]
          const pad = r + 1
          const spanX = width + pad * 2
          const spanY = height + pad * 2

          if (dtSec > 0) {
            let nx = px[i] + vx[i] * dtSec
            let ny = py[i] + vy[i] * dtSec
            if (nx < -pad) nx += spanX
            else if (nx > width + pad) nx -= spanX
            if (ny < -pad) ny += spanY
            else if (ny > height + pad) ny -= spanY
            px[i] = nx
            py[i] = ny
          }

          let drawY = (py[i] - scrollY * depth[i] + pad) % spanY
          if (drawY < 0) drawY += spanY
          drawY -= pad

          const a = baseAlpha[i] + (reducedMotion ? 0 : Math.sin(tSec * twinkleOmega[i] + twinklePhase[i]) * twinkleAmp[i])
          ctx.globalAlpha = a < 0.05 ? 0.05 : a > 0.5 ? 0.5 : a
          ctx.beginPath()
          ctx.arc(px[i], drawY, r, 0, TAU)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    }

    const configure = () => {
      const nextW = Math.max(1, canvas.clientWidth || window.innerWidth || 1)
      const nextH = Math.max(1, canvas.clientHeight || window.innerHeight || 1)
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
      if (nextW === width && nextH === height && dpr === prevDpr) return
      slateColor = readCssColor('--faint', '#7684A0')
      accentColor = readCssColor('--accent', '#5294F0')

      const prevW = width
      const prevH = height
      width = nextW
      height = nextH
      prevDpr = dpr
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      if (count === 0 || particleCount(width, height) !== count) {
        seedDots(width, height)
      } else if (prevW > 0 && prevH > 0) {
        const sx = width / prevW
        const sy = height / prevH
        for (let i = 0; i < count; i++) {
          px[i] *= sx
          py[i] *= sy
        }
      }
      draw(elapsedSec, 0)
    }

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      lastTs = 0
    }

    const tick = (ts: number) => {
      rafId = 0
      if (document.hidden || reducedMotion) return
      const dt = lastTs > 0 ? Math.min((ts - lastTs) / 1000, MAX_DT_SEC) : 0
      lastTs = ts
      elapsedSec += dt
      draw(elapsedSec, dt)
      rafId = requestAnimationFrame(tick)
    }

    const startLoop = () => {
      if (rafId !== 0 || document.hidden || reducedMotion) return
      lastTs = 0
      rafId = requestAnimationFrame(tick)
    }

    const onResizeDebounced = () => {
      if (resizeTimer !== null) clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        resizeTimer = null
        configure()
      }, RESIZE_DEBOUNCE_MS)
    }

    const onVisibility = () => {
      if (document.hidden) stopLoop()
      else startLoop()
    }

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches
      if (reducedMotion) {
        stopLoop()
        draw(elapsedSec, 0)
      } else {
        startLoop()
      }
    }

    configure()
    startLoop()

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(onResizeDebounced)
      observer.observe(canvas)
    } else {
      window.addEventListener('resize', onResizeDebounced)
    }
    document.addEventListener('visibilitychange', onVisibility)
    motionQuery?.addEventListener?.('change', onMotionChange)

    return () => {
      stopLoop()
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer)
        resizeTimer = null
      }
      observer?.disconnect()
      window.removeEventListener('resize', onResizeDebounced)
      document.removeEventListener('visibilitychange', onVisibility)
      motionQuery?.removeEventListener?.('change', onMotionChange)
    }
  }, [])

  return <canvas ref={ref} className="particles" aria-hidden="true" />
}

import { useEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { getLightNetworkInfo } from './api/devnetEnv'
import { Particles } from './particles'
import { Link } from './router'
import { IconArrow, Logo } from './ui'
import { PoolLogo } from './PoolLogo'
import { EXAMPLE_FEE_LOVELACE, EXAMPLE_REWARDS_LOVELACE } from './lib/constants'

/* ---------- scroll progress ----------
   Each scene is a tall section with a sticky stage. One listener writes the scene's progress
   (0 to 1) into the CSS variable --p; the stylesheet derives every motion from it. */

type Mode = 'pin' | 'pass'
interface Entry { el: HTMLElement; mode: Mode; on?: (p: number) => void; last: number }

const entries = new Set<Entry>()
let frame = 0

const clamp = (n: number) => Math.min(1, Math.max(0, n))

function measure() {
  frame = 0
  const vh = window.innerHeight
  const still = window.matchMedia('(prefers-reduced-motion: reduce), (max-height: 400px)').matches
  for (const e of entries) {
    const r = e.el.getBoundingClientRect()
    let p = 1
    if (still) p = e.mode === 'pass' ? 0 : 1
    else p = e.mode === 'pass' ? clamp(-r.top / r.height) : r.height > vh ? clamp(-r.top / (r.height - vh)) : 1
    p = Math.round(p * 1000) / 1000
    if (p === e.last) continue
    e.last = p
    e.el.style.setProperty('--p', String(p))
    e.on?.(p)
  }
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(measure)
}

function Scene({ id, className = '', mode = 'pin', on, children }: {
  id?: string; className?: string; mode?: Mode; on?: (p: number) => void; children: ReactNode
}) {
  const ref = useRef<HTMLElement>(null)
  const handler = useRef(on)
  useEffect(() => { handler.current = on })
  useEffect(() => {
    const entry: Entry = { el: ref.current!, mode, on: (p) => handler.current?.(p), last: -1 }
    entries.add(entry)
    schedule()
    return () => { entries.delete(entry) }
  }, [mode])
  return <section ref={ref} id={id} className={`scene scene-${mode} ${className}`}>{children}</section>
}

// Leave the final, static artwork in place when observation isn't available.
function useInView<T extends HTMLElement>(once = false) {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !window.IntersectionObserver) return
    const observer = new IntersectionObserver(([entry]) => {
      // At high zoom even a fully visible viewport may cover only a sliver of the section.
      el.classList.toggle('is-in', entry.isIntersecting)
      if (entry.isIntersecting && once) observer.disconnect()
    }, { rootMargin: '32px 0px' })
    el.classList.add('is-observed')
    observer.observe(el)
    return () => observer.disconnect()
  }, [once])
  return ref
}

/* ---------- example figures (the same rules as the app) ---------- */

const EXAMPLE_REWARDS = EXAMPLE_REWARDS_LOVELACE
const EXAMPLE_FEE = EXAMPLE_FEE_LOVELACE
const EXAMPLE_NET = EXAMPLE_REWARDS - EXAMPLE_FEE

function six(lovelace: bigint) {
  const whole = lovelace / 1_000_000n
  const frac = (lovelace % 1_000_000n).toString().padStart(6, '0')
  return `${whole.toLocaleString('en-US')}.${frac}`
}

function Launch({ large }: { large?: boolean }) {
  return (
    <Link to="/app" className={`btn btn-primary ${large ? 'btn-lg' : 'btn-md'}`}>
      Launch app<IconArrow size={large ? 16 : 14} />
    </Link>
  )
}

/* ---------- hero: the product in one loop ---------- */

const RINGS = [96, 172, 248, 324]
const DOTS: [number, number, string?][] = [
  [0, 205], [0, 20],
  [1, 322, 'a'], [1, 58, 'b'], [1, 150], [1, 246],
  [2, 12], [2, 96], [2, 128], [2, 200], [2, 282],
  [3, 40], [3, 168], [3, 228], [3, 262], [3, 318],
]

function polar(ring: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180
  return [Math.round((340 + RINGS[ring] * Math.cos(a)) * 10) / 10, Math.round((340 + RINGS[ring] * Math.sin(a)) * 10) / 10]
}

function Orrery() {
  const a = polar(1, 322)
  const b = polar(1, 58)
  return (
    <svg className="orrery" viewBox="0 0 680 680" aria-hidden="true">
      <g className="orrery-spin">
        {RINGS.map((r) => <circle key={r} className="or-ring" cx="340" cy="340" r={r} />)}
        <line className="or-link or-link-a" x1="340" y1="340" x2={a[0]} y2={a[1]} pathLength={1} />
        <line className="or-link or-link-b" x1="340" y1="340" x2={b[0]} y2={b[1]} pathLength={1} />
        <line className="or-reward or-reward-a" x1="340" y1="340" x2={a[0]} y2={a[1]} pathLength={1} />
        <line className="or-reward or-reward-b" x1="340" y1="340" x2={b[0]} y2={b[1]} pathLength={1} />
        {DOTS.map(([ring, deg, key], i) => {
          const [x, y] = polar(ring, deg)
          return key
            ? <g key={`${ring}-${deg}`} className={`or-pool or-pool-${key}`}>
                <circle className="or-corona" cx={x} cy={y} r="22" />
                <circle className="or-halo" cx={x} cy={y} r="15" />
                <circle className="or-dot" cx={x} cy={y} r="6.5" />
              </g>
            : <circle key={`${ring}-${deg}`} className="or-idle" style={{ animationDelay: `${-700 * i}ms` }} cx={x} cy={y} r={ring === 3 ? 3 : 4} />
        })}
      </g>
      <circle className="or-you-ring" cx="340" cy="340" r="24" />
      <circle className="or-you" cx="340" cy="340" r="9" />
      <text className="or-label" x="340" y="386" textAnchor="middle" fontSize={labelSize(13)}>Your stake</text>
    </svg>
  )
}

/* ---------- scene pictures ---------- */

const labelSize = (units: number) => `max(${units}px, var(--lv-label-min, 0px))`

const WATCH_LINK_A = 'M450 256 L450 212 L115 212 L75 172 L75 144'
const WATCH_LINK_B = 'M450 256 L450 212 L265 212 L225 172 L225 144'

function WatchArt() {
  return (
    <svg className="lw-art" viewBox="0 0 900 340" role="img" aria-label="Six pools in a group. Five are ranked by estimated return. One makes no blocks and is not ranked. The first pool reaches 90% saturation and your stake moves to the next pool.">
      <path className="lw-link lw-link-a" d={WATCH_LINK_A} pathLength={1} />
      <path className="lw-link lw-link-b" d={WATCH_LINK_B} pathLength={1} />
      <path className="or-reward lw-reward" d={WATCH_LINK_B} pathLength={1} />
      {[62, 38, 54, 47, 71, 20].map((sat, i) => {
        const x = 75 + i * 150
        const idle = i === 5
        const pool = idle ? 'lw-idle' : i === 0 ? 'lw-first' : i === 1 ? 'lw-second' : undefined
        return (
          <g key={x} className={pool} transform={`translate(${x} 104)`}>
            <text className="lw-rank" y="-60" fontSize={labelSize(14)}>{idle ? 'No blocks' : i + 1}</text>
            {i === 0 && <text className="lw-full" y="-60" fontSize={labelSize(14)}>90% saturated</text>}
            <g className="lw-pool">
              <g className="lw-rim">
                {!idle && <circle className="lw-corona" r="34" style={{ animationDirection: i % 2 ? 'reverse' : 'normal' }} />}
                <circle className="lw-ring" r="22" />
              </g>
              <circle className="lw-arc" r="22" pathLength={100} strokeDasharray={`${sat} 100`} transform="rotate(-90)" />
              <circle className="lw-core" r="6" style={{ animationDelay: `${-600 * i}ms` }} />
            </g>
          </g>
        )
      })}
      <g transform="translate(450 280)">
        <circle className="or-you-ring" r="24" />
        <circle className="or-you" r="9" />
        <text className="lw-label" x="38" dy=".35em" fontSize={labelSize(13)}>Your stake</text>
      </g>
    </svg>
  )
}

function Check({ x, y, off }: { x: number; y: number; off?: boolean }) {
  return (
    <g className={off ? 'lv-no' : 'lv-yes'} transform={`translate(${x} ${y})`}>
      <circle r="9" />
      {off
        ? <path d="M-3.2 -3.2 L3.2 3.2 M3.2 -3.2 L-3.2 3.2" />
        : <path d="M-4 0.2 L-1.2 3 L4.2 -2.8" />}
    </g>
  )
}

function PoolCard({ y, ticker, percent, tone, children }: { y: number; ticker: string; percent: number; tone: string; children?: ReactNode }) {
  return (
    <g transform={`translate(288 ${y})`}>
      <g className={`lv-pool lv-pool-${tone}`}>
        <rect className="lv-card" width="184" height="100" rx="12" />
        <rect className="lv-card-on" width="184" height="100" rx="12" />
        <PoolLogo ticker={ticker} size={28} x={16} y={16} />
        <text className="lv-t" x="51" y="35" fontSize={labelSize(14.5)}>{ticker}</text>
        <g className="lv-chip lv-chip-ok">
          <rect x="108" y="18" width="60" height="24" rx="12" />
          <text x="138" y="34" textAnchor="middle" fontSize={labelSize(11.5)}>Healthy</text>
        </g>
        <rect className="lv-track" x="18" y="57" width="148" height="6" rx="3" />
        <rect className="lv-fill" x="18" y="57" width={Math.round(148 * percent) / 100} height="6" rx="3" />
        <text className="lv-m lv-sub" x="18" y="84" fontSize={labelSize(13)}>{percent}% saturated</text>
        {children}
      </g>
    </g>
  )
}

function MoveArt() {
  return (
    <svg className="lv lv-move" viewBox="0 0 480 460" role="img" aria-label="Your stake is with KELP. KELP starts retiring. Your stake moves to NORTH. The balance does not change.">
      <path className="lv-link lv-link-a" d="M204 230 C 252 230, 240 64, 288 64" pathLength={1} />
      <path className="lv-flow lv-flow-a" d="M204 230 C 252 230, 240 64, 288 64" />
      <path className="lv-link lv-link-b" d="M204 230 L 288 230" pathLength={1} />
      <path className="lv-flow lv-flow-b" d="M204 230 L 288 230" />

      <g className="lv-account">
        <rect className="lv-card" x="8" y="168" width="196" height="124" rx="14" />
        <text className="lv-m" x="26" y="191" fontSize={labelSize(13.5)}>Your account</text>
        <text className="lv-t lv-num" x="26" y="226" fontSize="19">12,480.251934<tspan className="lv-m lv-unit" dx="5" fontSize={labelSize(12.5)}>ADA</tspan></text>
        <g className="lv-same">
          <line className="lv-rule" x1="26" y1="242" x2="186" y2="242" />
          <Check x={34} y={268} />
          <text className="lv-okt" x="50" y="272.5" fontSize={labelSize(13)}>Balance unchanged</text>
        </g>
      </g>

      <PoolCard y={14} ticker="KELP" percent={58} tone="a">
        <g className="lv-chip lv-chip-alert">
          <rect x="108" y="18" width="60" height="24" rx="12" />
          <text x="138" y="34" textAnchor="middle" fontSize={labelSize(11.5)}>Retiring</text>
        </g>
        <text className="lv-alt lv-sub2" x="18" y="84" fontSize={labelSize(13)}>Retires in 2 epochs</text>
      </PoolCard>
      <PoolCard y={180} ticker="NORTH" percent={41} tone="b" />
      <PoolCard y={346} ticker="TIDE" percent={66} tone="c" />
      <circle className="lv-plug lv-plug-a" cx="288" cy="64" r="5" />
      <circle className="lv-plug lv-plug-b" cx="288" cy="230" r="5" />
      <circle className="lv-plug lv-plug-home" cx="204" cy="230" r="5" />
    </svg>
  )
}

function SplitArt() {
  return (
    <svg className="lv lv-split" viewBox="0 0 480 362" role="img" aria-label="One account address in two parts. Your payment key spends ADA, withdraws rewards and closes the account. The stake part is the Vigil contract. It lets Vigil move your stake only within your group.">
      <text className="lv-m" x="10" y="34" fontSize={labelSize(13.5)}>Account address</text>
      <g className="lv-half lv-half-you">
        <rect className="lv-half-box" x="30" y="50" width="208" height="56" rx="8" />
        <rect className="lv-half-on" x="30" y="50" width="208" height="56" rx="8" />
        <text className="lv-mono" x="46" y="83.5" fontSize={labelSize(13.5)}>addr_test1…c9jhvy</text>
      </g>
      <g className="lv-half lv-half-script">
        <rect className="lv-half-box" x="242" y="50" width="208" height="56" rx="8" />
        <text className="lv-mono" x="258" y="83.5" fontSize={labelSize(13.5)}>zwj9wx…wgl9r8f</text>
      </g>

      <g className="lv-col lv-col-you">
        <text className="lv-t" x="10" y="156" fontSize="18">Payment key</text>
        <text className="lv-acc" x="10" y="178" fontSize={labelSize(13.5)}>Yours</text>
        <line className="lv-rule" x1="10" y1="194" x2="220" y2="194" />
        <g className="lv-row"><Check x={20} y={224} /><text className="lv-t2" x="40" y="229" fontSize={labelSize(15)}>Spend ADA</text></g>
        <g className="lv-row"><Check x={20} y={260} /><text className="lv-t2" x="40" y="265" fontSize={labelSize(15)}>Withdraw rewards</text></g>
        <g className="lv-row"><Check x={20} y={296} /><text className="lv-t2" x="40" y="301" fontSize={labelSize(15)}>Close the account</text></g>
      </g>
      <g className="lv-col lv-col-script">
        <text className="lv-t" x="260" y="156" fontSize="18">Stake part</text>
        <text className="lv-m" x="260" y="178" fontSize={labelSize(13.5)}>Vigil contract</text>
        <line className="lv-rule" x1="260" y1="194" x2="470" y2="194" />
        <g className="lv-row">
          <Check x={270} y={224} />
          <text className="lv-t2 lv-move-stake" x="290" y="229" fontSize={labelSize(15)}>Move stake</text>
          <text className="lv-m lv-in-group" x="374" y="229" fontSize={labelSize(13)}>in your group</text>
        </g>
        <g className="lv-row"><Check x={270} y={260} off /><text className="lv-f2" x="290" y="265" fontSize={labelSize(15)}>Spend ADA</text></g>
        <g className="lv-row"><Check x={270} y={296} off /><text className="lv-f2" x="290" y="301" fontSize={labelSize(15)}>Withdraw rewards</text></g>
        <g className="lv-row"><Check x={270} y={332} off /><text className="lv-f2" x="290" y="337" fontSize={labelSize(15)}>Close the account</text></g>
      </g>
    </svg>
  )
}

function FeeArt({ counter }: { counter: RefObject<SVGTSpanElement | null> }) {
  return (
    <svg className="lv lv-fee" viewBox="0 0 480 330" role="img" aria-label={`Example: Of ${six(EXAMPLE_REWARDS)} ADA in rewards, ${six(EXAMPLE_NET)} ADA remains after the Vigil fee, before the network fee. The Vigil fee is ${six(EXAMPLE_FEE)} ADA.`}>
      <text className="lv-m" x="10" y="34" fontSize={labelSize(13.5)}>Rewards you withdraw</text>
      <g className="lv-tag"><rect x="392" y="17" width="78" height="24" rx="12" /><text x="431" y="33.5" textAnchor="middle" fontSize={labelSize(12)}>Example</text></g>
      <text className="lv-t lv-num" x="10" y="92" fontSize="46">
        <tspan ref={counter}>{six(EXAMPLE_REWARDS)}</tspan><tspan className="lv-m lv-unit" dx="10" fontSize="19">ADA</tspan>
      </text>

      <rect className="lv-track" x="10" y="124" width="460" height="30" rx="6" />
      <g className="lv-grow">
        <rect className="lv-net" x="10" y="124" width="435" height="30" rx="6" />
        <rect className="lv-cut" x="447" y="124" width="23" height="30" rx="6" />
      </g>

      <g className="lv-out lv-out-net">
        <path className="lv-lead" d="M22 162 V 232" />
        <text className="lv-m" x="34" y="194" fontSize={labelSize(13.5)}>After Vigil fee</text>
        <text className="lv-t lv-num" x="34" y="228" fontSize="25">{six(EXAMPLE_NET)}<tspan className="lv-m lv-unit" dx="6" fontSize={labelSize(13.5)}>ADA</tspan></text>
        <text className="lv-m" x="34" y="253" fontSize={labelSize(13.5)}>Before network fee</text>
      </g>
      <g className="lv-out lv-out-cut">
        <rect className="lv-cut-swatch" x="326" y="184" width="10" height="10" rx="2.5" />
        <text className="lv-m" x="344" y="194" fontSize={labelSize(13.5)}>Vigil fee</text>
        <text className="lv-t lv-num" x="344" y="228" fontSize="19">{six(EXAMPLE_FEE)}<tspan className="lv-m lv-unit" dx="5" fontSize={labelSize(12.5)}>ADA</tspan></text>
      </g>
      <g className="lv-zero">
        <line className="lv-rule" x1="10" y1="292" x2="470" y2="292" />
        <text className="lv-m" x="10" y="318" fontSize={labelSize(13.5)}>Deposits, ADA withdrawals, pool moves</text>
        <text className="lv-t lv-num" x="470" y="318" textAnchor="end" fontSize={labelSize(13.5)}>No Vigil fee</text>
      </g>
    </svg>
  )
}

function LeaveArt() {
  return (
    <svg className="lv lv-leave" viewBox="0 0 480 362" role="img" aria-label="Leaving takes two transactions. First close the account: rewards and the 2 ADA deposit come back. Then withdraw ADA to your wallet's own address.">
      <line className="lv-rail" x1="34" y1="40" x2="34" y2="330" />
      <line className="lv-rail-on lv-rail-1" x1="34" y1="40" x2="34" y2="185" pathLength={1} />
      <line className="lv-rail-on lv-rail-2" x1="34" y1="185" x2="34" y2="330" pathLength={1} />

      <circle className="lv-node lv-node-0" cx="34" cy="40" r="9" />
      <text className="lv-t" x="68" y="38" fontSize="18">Vigil account</text>
      <text className="lv-m" x="68" y="60" fontSize={labelSize(13.5)}>Open</text>

      <g className="lv-step lv-step-1">
        <rect className="lv-stepbox" x="68" y="88" width="270" height="50" rx="10" />
        <text className="lv-acc lv-num" x="86" y="119" fontSize={labelSize(15)}>1</text>
        <text className="lv-t" x="106" y="119" fontSize={labelSize(15.5)}>Close account</text>
        <text className="lv-m lv-signature" x="322" y="119" textAnchor="end" fontSize={labelSize(13)}>one signature</text>
      </g>

      <circle className="lv-node lv-node-1" cx="34" cy="185" r="9" />
      <g className="lv-mid">
        <text className="lv-t" x="68" y="183" fontSize="18">Closed</text>
        <text className="lv-m" x="68" y="205" fontSize={labelSize(13.5)}>Rewards and the 2 ADA deposit returned</text>
      </g>

      <g className="lv-step lv-step-2">
        <rect className="lv-stepbox" x="68" y="233" width="270" height="50" rx="10" />
        <text className="lv-acc lv-num" x="86" y="264" fontSize={labelSize(15)}>2</text>
        <text className="lv-t" x="106" y="264" fontSize={labelSize(15.5)}>Withdraw ADA</text>
        <text className="lv-m lv-signature" x="322" y="264" textAnchor="end" fontSize={labelSize(13)}>one signature</text>
      </g>

      <circle className="lv-node lv-node-2" cx="34" cy="330" r="9" />
      <g className="lv-end">
        <text className="lv-t" x="68" y="336" fontSize="18">Your wallet</text>
      </g>
    </svg>
  )
}

function VaultArt() {
  return (
    <svg className="lv lnext-art" viewBox="0 0 480 224" role="img" aria-label="Today's account uses your key for the payment part and the Vigil contract for the stake part. A vault would use a vault contract for the payment part and keep the Vigil contract for the stake part.">
      <g className="lnext-row">
        <text className="lv-t" x="10" y="18" fontSize={labelSize(15)}>Today's account</text>
        <g transform="translate(10 30)">
          <rect className="lnext-box lnext-key" width="228" height="60" rx="8" />
          <text className="lv-m" x="16" y="24" fontSize={labelSize(13.5)}>Payment part</text>
          <text className="lv-t" x="16" y="45" fontSize={labelSize(16)}>Your key</text>
        </g>
        <g transform="translate(242 30)">
          <rect className="lnext-box lnext-script" width="228" height="60" rx="8" />
          <text className="lv-m" x="16" y="24" fontSize={labelSize(13.5)}>Stake part</text>
          <text className="lv-t" x="16" y="45" fontSize={labelSize(16)}>Vigil contract</text>
        </g>
      </g>
      <g className="lnext-row">
        <text className="lv-t" x="10" y="142" fontSize={labelSize(15)}>Vault</text>
        <g transform="translate(10 154)">
          <rect className="lnext-box lnext-script lnext-payment" width="228" height="60" rx="8" />
          <text className="lv-m" x="16" y="24" fontSize={labelSize(13.5)}>Payment part</text>
          <text className="lv-t" x="16" y="45" fontSize={labelSize(16)}>Vault contract</text>
        </g>
        <g transform="translate(242 154)">
          <rect className="lnext-box lnext-script" width="228" height="60" rx="8" />
          <text className="lv-m" x="16" y="24" fontSize={labelSize(13.5)}>Stake part</text>
          <text className="lv-t" x="16" y="45" fontSize={labelSize(16)}>Vigil contract</text>
        </g>
      </g>
    </svg>
  )
}

/* ---------- page ---------- */

function Caption({ n, title, children }: { n: string; title: string; children?: ReactNode }) {
  return (
    <div className="scene-cap">
      <span className="scene-n"><span className="scene-progress" aria-hidden="true" />{n}</span>
      <h2>{title}</h2>
      {children}
    </div>
  )
}

export function Landing() {
  const watch = useInView<HTMLElement>()
  const next = useInView<HTMLDivElement>(true)
  const close = useInView<HTMLDivElement>(true)
  const counter = useRef<SVGTSpanElement>(null)
  const { isDevnet, network } = getLightNetworkInfo()
  const netChip = isDevnet ? 'Cardano devnet' : `Cardano ${network}`

  useEffect(() => {
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [])

  const count = (p: number) => {
    const t = clamp((p - 0.06) / 0.4)
    const eased = 1 - (1 - t) ** 3
    const value = (EXAMPLE_REWARDS * BigInt(Math.round(eased * 10000))) / 10000n
    if (!counter.current) return
    counter.current.textContent = six(value)
    counter.current.ownerSVGElement?.style.setProperty('--g', String(Math.round(eased * 1000) / 1000))
  }

  return (
    <div className="land">
      <Particles />
      <header className="lnav">
        <div className="lnav-in">
          <Link className="brand" to="/" aria-label="Vigil, home"><Logo /><span>Vigil</span></Link>
          <Link className="lnav-link" to="/how">How it works</Link>
          <Launch />
        </div>
      </header>

      <main>
        <Scene className="lhero" mode="pass">
          <div className="lhero-bg" />
          <div className="lhero-in">
            <div className="lhero-text">
              <p className="lhero-kicker">
                <span className="hhero-kicker"><span className="chip-dot" />{netChip}</span>
                <span>Stake optimizer and load balancer</span>
              </p>
              <h1>When a pool fails, Vigil moves your stake. <span>Not your ADA.</span></h1>
              <p className="lhero-lead">Only your wallet can spend the ADA.</p>
              <div className="lhero-actions">
                <Launch large />
              </div>
            </div>
            <div className="lhero-art"><Orrery /></div>
          </div>
          <a className="lhero-cue" href="#watch" aria-label="Scroll to see how it works"><span /></a>
        </Scene>

        <section className="lwatch" id="watch" ref={watch}>
          <h2>A pool fills up. Your stake moves on.</h2>
          <WatchArt />
          <p>Pools in your group, ranked by estimated return.</p>
        </section>

        <Scene id="move" className="scene-move">
          <div className="scene-stage">
            <Caption n="01 / 04" title="A pool fails. Your stake moves.">
              <ol className="scene-steps">
                <li>Your pool is healthy.</li>
                <li>It starts retiring.</li>
                <li>Vigil moves your stake within your group.</li>
              </ol>
            </Caption>
            <div className="scene-vis"><MoveArt /></div>
          </div>
        </Scene>

        <Scene id="keys" className="scene-split">
          <div className="scene-stage">
            <Caption n="02 / 04" title="One address, two parts." />
            <div className="scene-vis"><SplitArt /></div>
          </div>
        </Scene>

        <Scene id="fee" className="scene-fee" on={count}>
          <div className="scene-stage">
            <Caption n="03 / 04" title="5% of rewards, only when you withdraw.">
              <p>A minimum fee applies.</p>
            </Caption>
            <div className="scene-vis"><FeeArt counter={counter} /></div>
          </div>
        </Scene>

        <Scene id="leave" className="scene-leave">
          <div className="scene-stage">
            <Caption n="04 / 04" title="Leave in two transactions." />
            <div className="scene-vis"><LeaveArt /></div>
          </div>
        </Scene>

        <section className="lnext" id="next" aria-labelledby="next-title">
          <div className="lnext-in" ref={next}>
            <div className="scene-cap">
              <span className="lnext-tag">Planned</span>
              <h2 id="next-title"><span>An optional vault.</span>{' '}<span>Keep your account.</span></h2>
              <p>A vault could put staked ADA to work in lending or liquidity. A smart contract, not your key alone, would control that ADA.</p>
            </div>
            <div className="scene-vis"><VaultArt /></div>
          </div>
        </section>

        <section className="lcta" id="close">
          <div className="lcta-bg" />
          <div className="lcta-in" ref={close}>
            <h2>See your pool's status before you decide.</h2>
            <p>Connecting your wallet signs nothing.</p>
            <div className="lhero-actions">
              <Launch large />
            </div>
          </div>
        </section>
      </main>

      <footer className="hfoot">
        <div className="hfoot-in">
          <span className="hfoot-brand"><Logo /><span>Vigil</span></span>
        </div>
      </footer>
    </div>
  )
}

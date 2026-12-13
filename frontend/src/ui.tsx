// Small shared pieces: figures, buttons, chips, cards, dialog shell, receipt, notices.
import { useEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { Network, Pool, PoolHealth } from './api/types'
import type { Quote } from './lib/fees'
import { explorerAddressUrl, healthWord, percent, splitAda } from './lib/format'
import { Link } from './router'

/* ---------- figures ---------- */

export function Ada({ lovelace, sign, unit = true, short = false, className = '' }: {
  lovelace: bigint; sign?: string; unit?: boolean; short?: boolean; className?: string
}) {
  const { int, frac } = splitAda(lovelace)
  return (
    <span className={`ada ${className}`}>
      {sign && <span className="ada-sign">{sign}</span>}
      <span className="ada-int">{int}</span>
      {!(short && frac === '000000') && <span className="ada-frac">.{frac}</span>}
      {unit && <span className="ada-unit"> ADA</span>}
    </span>
  )
}

/* ---------- icons (16px, stroke) ---------- */

const icon = (d: ReactNode) => function Icon({ size = 16 }: { size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
  )
}
export const IconExternal = icon(<><path d="M6.5 3.5h-3v9h9v-3" /><path d="M9.5 2.5h4v4" /><path d="M13.5 2.5 7.5 8.5" /></>)
export const IconCheck = icon(<path d="m3 8.5 3.2 3.2L13 4.8" />)
export const IconClose = icon(<><path d="m4 4 8 8" /><path d="m12 4-8 8" /></>)
export const IconChevron = icon(<path d="m4 6 4 4 4-4" />)
export const IconArrow = icon(<><path d="M3 8h10" /><path d="m9 4 4 4-4 4" /></>)
export const IconCopy = icon(<><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 3.5v-1h-8v8h1" /></>)
export const IconInfo = icon(<><circle cx="8" cy="8" r="5.5" /><path d="M8 7.2v3.6" /><path d="M8 5.2v.1" /></>)
export const IconAlert = icon(<><path d="M8 2.5 14 13H2L8 2.5Z" /><path d="M8 6.8v2.8" /><path d="M8 11.3v.1" /></>)
export const IconOverview = icon(<><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="9" width="4.5" height="4.5" rx="1.2" /></>)
export const IconPools = icon(<><path d="M6 4h7.5" /><path d="M6 8h7.5" /><path d="M6 12h7.5" /><path d="M2.8 4v.1" /><path d="M2.8 8v.1" /><path d="M2.8 12v.1" /></>)
export const IconRewards = icon(<><path d="M3.5 13.5v-4" /><path d="M8 13.5v-11" /><path d="M12.5 13.5v-7" /></>)
export const IconActivity = icon(<><path d="M2.5 5.5h10" /><path d="m10 3 2.5 2.5L10 8" /><path d="M13.5 10.5h-10" /><path d="m6 8-2.5 2.5L6 13" /></>)
export const IconAccount = icon(<><circle cx="5.5" cy="10.5" r="3" /><path d="m7.7 8.3 5.8-5.8" /><path d="m11 5 2 2" /></>)
export const IconLock = icon(<><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></>)

export function Logo() {
  return (
    <svg className="logo-mark" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      <circle cx="11" cy="11" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="11" cy="11" r="3.5" fill="var(--accent)" />
    </svg>
  )
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <svg className="spinner" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="2" />
      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

/* ---------- buttons, chips ---------- */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost'
  size?: 'sm' | 'md' | 'lg'
  block?: boolean
  busy?: boolean
}
export function Button({ variant = 'secondary', size = 'md', block, busy, className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} disabled={disabled || busy}
      className={`btn btn-${variant} btn-${size}${block ? ' btn-block' : ''} ${className}`}>
      {busy && <Spinner size={14} />}
      {children}
    </button>
  )
}

export function LinkButton({ className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={`linkbtn ${className}`} />
}

export function Launch({ large }: { large?: boolean }) {
  return (
    <Link to="/app" className={`btn btn-primary ${large ? 'btn-lg' : 'btn-md'}`}>
      Launch app<IconArrow size={large ? 16 : 14} />
    </Link>
  )
}

export function ExtLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="extlink" href={href} target="_blank" rel="noreferrer">
      {children}<IconExternal size={12} />
    </a>
  )
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'alert' | 'bad' | 'accent'
export function Chip({ tone = 'neutral', dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span className={`chip chip-${tone}`}>
      {dot && <span className="chip-dot" />}
      {children}
    </span>
  )
}

const HEALTH_TONE: Record<PoolHealth, Tone> = {
  healthy: 'ok',
  saturated: 'warn',
  retiring: 'alert',
  retired: 'bad',
  ineligible: 'warn',
}
export const healthTone = (p: Pool | null): Tone => (p ? HEALTH_TONE[p.health] : 'neutral')
export function HealthChip({ pool }: { pool: Pool | null }) {
  return <Chip tone={healthTone(pool)} dot>{healthWord(pool)}</Chip>
}

/** Saturation meter. The scale runs to 120% so that going over 100% is visible. */
export function Meter({ value, label }: { value: number; label?: string }) {
  const SCALE = 1.2
  const tone = value > 1 ? 'warn' : value > 0.9 ? 'near' : 'ok'
  return (
    <span className={`meter meter-${tone}`} role="img" aria-label={label ?? `${percent(value)}% saturated`}>
      <span className="meter-fill" style={{ width: `${Math.min(value / SCALE, 1) * 100}%` }} />
      <span className="meter-mark" style={{ left: `${(1 / SCALE) * 100}%` }} />
    </span>
  )
}

/* ---------- cards ---------- */

export function Card({ title, sub, action, children, className = '', flush }: {
  title?: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean
}) {
  return (
    <section className={`card ${className}`}>
      {(title || action) && (
        <header className="card-head">
          <div>
            {title && <h2 className="card-title">{title}</h2>}
            {sub && <p className="card-sub">{sub}</p>}
          </div>
          {action && <div className="card-action">{action}</div>}
        </header>
      )}
      <div className={flush ? 'card-body card-flush' : 'card-body'}>{children}</div>
    </section>
  )
}

export function Skeleton({ w = '100%', h = 14 }: { w?: number | string; h?: number }) {
  return <span className="skel" style={{ width: w, height: h }} />
}

export function TableSkeleton() {
  return (
    <div className="tableskel" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i}><Skeleton w={28} /><Skeleton w={140} /><Skeleton w={120} /><Skeleton w={60} /><Skeleton w={80} /><Skeleton w={90} /></div>
      ))}
    </div>
  )
}

export function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading your account">
      <div className="stats">
        {[0, 1, 2, 3].map((i) => (
          <section className="stat" key={i}><Skeleton w={110} h={12} /><Skeleton w={180} h={30} /><Skeleton w={150} h={12} /></section>
        ))}
      </div>
      <div className="row row-7-5">
        <Card title="Your pool"><Skeleton w="60%" h={22} /><Skeleton h={64} /><Skeleton w="80%" /></Card>
        <Card title="Your account"><Skeleton h={48} /><Skeleton w="70%" /><Skeleton w="50%" /></Card>
      </div>
      <Card title="Pools" flush><TableSkeleton /></Card>
    </div>
  )
}

export function Notice({ tone = 'info', title, children, action }: {
  tone?: 'info' | 'warn' | 'bad' | 'ok'; title?: ReactNode; children?: ReactNode; action?: ReactNode
}) {
  return (
    <div className={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : undefined}>
      <span className="notice-icon">{tone === 'info' ? <IconInfo /> : tone === 'ok' ? <IconCheck /> : <IconAlert />}</span>
      <div className="notice-text">
        {title && <strong>{title}</strong>}
        {children && <span>{children}</span>}
      </div>
      {action}
    </div>
  )
}

/* ---------- dialog ---------- */

export function Dialog({ title, onClose, children, footer, wide }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Read before mounting the dialog's children: an autoFocus input can move focus during commit.
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement)
  useEffect(() => {
    const dialog = ref.current
    dialog?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key !== 'Tab' || !ref.current) return
      const items = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input, select, details > summary, [tabindex="0"]')]
        .filter((item) => !item.closest('details:not([open])') || item.matches('details:not([open]) > summary'))
      if (items.length === 0) return
      const first = items[0], last = items[items.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    document.body.classList.add('has-dialog')
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.classList.remove('has-dialog')
      queueMicrotask(() => {
        // Let the closing commit remove the modal and its inert state. Do not steal focus from a replacement dialog.
        if (dialog?.isConnected || document.querySelector('[role="dialog"][aria-modal="true"]')) return
        if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body &&
            !opener.matches(':disabled') && !opener.closest('[inert], [hidden]')) {
          opener.focus({ preventScroll: true })
          if (document.activeElement === opener) return
        }
        for (const selector of ['main h1, .mainbar-title', 'main']) {
          const fallback = document.querySelector<HTMLElement>(selector)
          if (!fallback || fallback.closest('[inert], [hidden]')) continue
          if (!fallback.hasAttribute('tabindex')) fallback.tabIndex = -1
          fallback.focus({ preventScroll: true })
          if (document.activeElement === fallback) return
        }
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`dialog${wide ? ' dialog-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}><IconClose /></button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer className="dialog-foot">{footer}</footer>}
      </div>
    </div>
  )
}

const STEPS = ['Review', 'Sign', 'Done']
/** active: 0 review, 1 signing, 2 waiting for the network, 3 confirmed */
export function Stepper({ active }: { active: number }) {
  return (
    <ol className="stepper" aria-label="Progress">
      {STEPS.map((label, i) => {
        const done = active > i || active === 3
        const current = !done && (active === i || (active === 2 && i === 2))
        return (
          <li key={label} className={done ? 'is-done' : current ? 'is-current' : ''} aria-current={current ? 'step' : undefined}>
            <span className="step-dot">{done ? <IconCheck size={12} /> : i + 1}</span>
            <span className="step-label">{i === 2 && active === 2 ? 'Confirming' : label}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** A receipt: every amount that moves, then where it ends up. null amounts are still being built. */
export function Receipt({ quote, idle }: { quote: Quote; idle?: boolean }) {
  const blank = idle ? <span className="faint">—</span> : null
  return (
    <dl className="receipt">
      {quote.lines.map((l) => (
        <div className="receipt-row" key={l.label}>
          <dt>{l.label}</dt>
          <dd>{l.lovelace === null ? blank ?? <Skeleton w={96} /> : <Ada lovelace={l.lovelace} sign={l.sign} />}</dd>
        </div>
      ))}
      <div className="receipt-row receipt-total">
        <dt>{quote.totalLabel}</dt>
        <dd>{quote.totalLovelace === null ? blank ?? <Skeleton w={120} h={18} /> : <Ada lovelace={quote.totalLovelace} sign={quote.totalLovelace < 0n ? '−' : undefined} />}</dd>
      </div>
      {quote.after && (
        <div className="receipt-row receipt-after">
          <dt>{quote.after.label}</dt>
          <dd>{quote.after.lovelace === null ? <span className="faint">—</span> : <Ada lovelace={quote.after.lovelace} />}</dd>
        </div>
      )}
    </dl>
  )
}

/* ---------- toasts ---------- */

export interface ToastItem { id: number; text: string; href?: string; tone?: 'ok' | 'info' }
export function Toasts({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div className="toast" key={t.id}>
          <span className={`toast-icon toast-${t.tone ?? 'ok'}`}>{t.tone === 'info' ? <Spinner size={14} /> : <IconCheck />}</span>
          <span className="toast-text">{t.text}</span>
          {t.href && <ExtLink href={t.href}>View</ExtLink>}
          <button type="button" className="iconbtn" aria-label="Dismiss" onClick={() => onDismiss(t.id)}><IconClose size={14} /></button>
        </div>
      ))}
    </div>
  )
}

/* ---------- custody: what Vigil can and cannot do ---------- */

export const VIGIL_CAN = ['Move your stake to another pool in your group']
export const VIGIL_CANNOT = [
  'Move or spend your ADA',
  'Withdraw your rewards',
  'Change your governance vote',
  'Close your account',
  'Delegate outside your group',
]
export const YOU_CAN = ['Withdraw your ADA', 'Withdraw rewards', 'Close the account and get the deposit back']

export function Permissions({ compact }: { compact?: boolean }) {
  return (
    <div className={`perms${compact ? ' perms-compact' : ''}`}>
      <div className="perms-col">
        <h3>Vigil can</h3>
        <ul>{VIGIL_CAN.map((t) => <li key={t}><span className="perm-mark perm-can"><IconCheck size={12} /></span>{t}</li>)}</ul>
      </div>
      <div className="perms-col">
        <h3>Vigil cannot</h3>
        <ul>{VIGIL_CANNOT.map((t) => <li key={t}><span className="perm-mark perm-cannot"><IconClose size={12} /></span>{t}</li>)}</ul>
      </div>
      <div className="perms-col">
        <h3>You can, at any time</h3>
        <ul>{YOU_CAN.map((t) => <li key={t}><span className="perm-mark perm-you"><IconCheck size={12} /></span>{t}</li>)}</ul>
      </div>
      <p className="perms-note">
        <IconLock size={14} />Enforced on chain by the account's smart contract, not by a promise.
      </p>
    </div>
  )
}

/* ---------- the account address, drawn as its two parts ---------- */

// A base address is a header byte, 28 bytes of payment credential and 28 bytes of stake credential.
// In bech32 that puts the boundary about 47 characters after the "1" separator.
function addressParts(address: string) {
  const start = address.indexOf('1') + 1
  const cut = Math.min(address.length, start + 47)
  return { payment: address.slice(0, cut), stake: address.slice(cut) }
}

export function AddressAnatomy({
  address,
  network = 'preprod',
  compact,
  plain,
  closed,
  isDevnet,
}: {
  address: string
  network?: Network
  compact?: boolean
  plain?: boolean
  closed?: boolean
  isDevnet?: boolean
}) {
  const { payment, stake } = addressParts(address)
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(address).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className={`anatomy${compact ? ' anatomy-compact' : ''}${closed ? ' is-closed' : ''}`}>
      <p className="anatomy-addr" aria-label={plain ? 'Example account address' : 'Account address'}>
        <span className="anatomy-pay">{compact ? `${payment.slice(0, 14)}…${payment.slice(-6)}` : payment}</span>
        <span className="anatomy-stake">{compact ? `${stake.slice(0, 6)}…${stake.slice(-8)}` : stake}</span>
      </p>
      <div className="anatomy-legend">
        <div className="anatomy-key">
          <span className="swatch swatch-pay" />
          <div><strong>Payment key: yours</strong><span>Only your wallet can spend this ADA.</span></div>
        </div>
        <div className="anatomy-key">
          <span className="swatch swatch-stake" />
          {closed
            ? <div><strong>Stake part: Vigil contract, deregistered</strong><span>Vigil controls nothing. This ADA is not staked.</span></div>
            : <div><strong>Stake part: Vigil contract</strong><span>Lets Vigil move your stake to a pool in your group. Nothing else.</span></div>}
        </div>
      </div>
      {!compact && !plain && (
        <div className="anatomy-actions">
          <LinkButton onClick={copy}><IconCopy size={14} />{copied ? 'Copied' : 'Copy address'}</LinkButton>
          {!isDevnet && <ExtLink href={explorerAddressUrl(address, network)}>View on explorer</ExtLink>}
        </div>
      )}
    </div>
  )
}

export function TxDetails({ title = 'Details', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="tx-details">
      <summary>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
        </svg>
        {title}
      </summary>
      <div className="tx-details-content">{children}</div>
    </details>
  )
}

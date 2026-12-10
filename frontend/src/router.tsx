import { useSyncExternalStore } from 'react'
import type { AnchorHTMLAttributes, MouseEvent } from 'react'

const TRANSIENT = ['dialog', 'step', 'reject']

function subscribe(cb: () => void) {
  window.addEventListener('popstate', cb)
  return () => window.removeEventListener('popstate', cb)
}

function current() {
  const p = window.location.pathname.replace(/\/+$/, '')
  return p === '' ? '/' : p
}

/** The current path, without a trailing slash. */
export function usePath() {
  return useSyncExternalStore(subscribe, current)
}

/** A path with the current query carried over, minus one-off dialog parameters. */
export function href(path: string) {
  const q = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
  for (const k of TRANSIENT) q.delete(k)
  const s = q.toString()
  return s ? `${path}?${s}` : path
}

export function navigate(path: string) {
  window.history.pushState(null, '', href(path))
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> { to: string }

export function Link({ to, onClick, children, ...rest }: LinkProps) {
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(to)
  }
  return <a href={href(to)} onClick={click} {...rest}>{children}</a>
}

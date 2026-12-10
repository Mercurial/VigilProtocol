// Runtime mode selection: Live is the default; Demo is explicit via `?demo` or `?s=`.

export type AppMode = 'live' | 'demo'

export function getAppMode(search: string = typeof window !== 'undefined' ? window.location.search : ''): AppMode {
  const q = new URLSearchParams(search)
  return q.has('demo') || q.has('s') ? 'demo' : 'live'
}

export const DEMO_HREF = '/app?demo'
export const LIVE_HREF = '/app'

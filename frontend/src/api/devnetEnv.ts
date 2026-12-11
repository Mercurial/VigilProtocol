// Lightweight zero-MeshJS helper for landing, /how, and provider checks so landing
// pages never pull `@meshsdk/core` or `vigil-off-chain` into the initial chunk.
import rawDeployment from '../deployment.json'
import { isLoopbackUrl } from './devnetProxyConfig'
import type { Network } from './types'

declare const __VIGIL_ROOT_INDEXER_URL__: string | undefined
declare const __VIGIL_DEVNET_SERVICE_URL__: string | undefined
declare const __VIGIL_DEVNET_PROXY__: boolean | undefined

export interface LightNetworkInfo {
  network: Network
  isDevnet: boolean
  devnetServiceUrl: string | null
}

export interface DevnetRuntimeInfo {
  epochLengthSec?: number
  cooldownEpochs?: number
}

function defaultBrowserOrigin(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const origin = window.location?.origin
  return typeof origin === 'string' && /^https?:\/\//.test(origin) ? origin : undefined
}

/** True only when Vite `serve` registered the local devnet proxy from a loopback root `.env` `INDEXER_URL`. */
export function hasDevnetProxy(): boolean {
  try {
    return typeof __VIGIL_DEVNET_PROXY__ === 'boolean' ? __VIGIL_DEVNET_PROXY__ : false
  } catch {
    return false
  }
}

/**
 * Single source of truth for whether an indexer URL refers to a local devnet:
 * - Always true for absolute loopback URLs (`localhost`, `127.0.0.1`, `[::1]`).
 * - True for `/yaci-api` (relative or same-origin absolute) ONLY when `devnetProxy`
 *   is true (i.e. served by the Vite dev server started with a loopback root `.env`
 *   `INDEXER_URL`, including `FRONTEND_HOST=0.0.0.0`). In `vite build` `devnetProxy`
 *   is always false.
 */
export function isLocalDevnetUrl(
  url: string,
  origin: string | undefined = defaultBrowserOrigin(),
  devnetProxy: boolean = hasDevnetProxy(),
): boolean {
  const trimmed = url.trim()
  if (!trimmed) return false
  if (trimmed === '/yaci-api' || trimmed.startsWith('/yaci-api/')) {
    return devnetProxy
  }
  if (isLoopbackUrl(trimmed)) return true
  if (devnetProxy && origin) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
      const page = new URL(origin)
      if (
        parsed.origin === page.origin &&
        (parsed.pathname === '/yaci-api' || parsed.pathname.startsWith('/yaci-api/'))
      ) {
        return true
      }
    } catch {
      return false
    }
  }
  return false
}

export interface LightNetworkInfoOptions {
  env?: { VITE_INDEXER_URL?: string }
  rootIndexerUrl?: string
  devnetServiceUrl?: string
  origin?: string
  devnetProxy?: boolean
}

export function getLightNetworkInfo(options?: LightNetworkInfoOptions): LightNetworkInfo {
  const network = (rawDeployment as { network?: Network }).network ?? 'preprod'
  const env = options?.env ?? (import.meta.env as { VITE_INDEXER_URL?: string })
  let rootIndexer = ''
  let builtSvc = ''
  if (options?.rootIndexerUrl !== undefined) {
    rootIndexer = options.rootIndexerUrl.trim()
  } else {
    try {
      if (typeof __VIGIL_ROOT_INDEXER_URL__ === 'string') rootIndexer = __VIGIL_ROOT_INDEXER_URL__.trim()
    } catch {
      // not defined outside Vite
    }
  }
  if (options?.devnetServiceUrl !== undefined) {
    builtSvc = options.devnetServiceUrl.trim()
  } else {
    try {
      if (typeof __VIGIL_DEVNET_SERVICE_URL__ === 'string') builtSvc = __VIGIL_DEVNET_SERVICE_URL__.trim()
    } catch {
      // not defined outside Vite
    }
  }
  const indexerUrl = (env.VITE_INDEXER_URL ?? '').trim() || rootIndexer
  const isDevnet = isLocalDevnetUrl(
    indexerUrl,
    options && 'origin' in options ? options.origin : defaultBrowserOrigin(),
    options?.devnetProxy ?? hasDevnetProxy(),
  )
  const devnetServiceUrl = isDevnet ? (builtSvc || null) : null
  return { network, isDevnet, devnetServiceUrl }
}

export async function fetchDevnetRuntimeInfo(devnetServiceUrl: string | null): Promise<DevnetRuntimeInfo> {
  if (!devnetServiceUrl) return {}
  try {
    const res = await fetch(`${devnetServiceUrl.replace(/\/+$/, '')}/config`, {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return {}
    const data = (await res.json()) as { epochLengthSec?: number; cooldownEpochs?: number }
    return {
      epochLengthSec:
        typeof data.epochLengthSec === 'number' && data.epochLengthSec > 0 ? data.epochLengthSec : undefined,
      cooldownEpochs:
        typeof data.cooldownEpochs === 'number' && data.cooldownEpochs >= 0 ? data.cooldownEpochs : undefined,
    }
  } catch {
    return {}
  }
}

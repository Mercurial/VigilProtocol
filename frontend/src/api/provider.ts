// Browser provider configuration (stored in localStorage only; never logs keys).
import { BlockfrostProvider, KoiosProvider, YaciProvider } from '@meshsdk/core'
import {
  blockfrostPoolSource,
  koiosPoolSource,
  type MetadataLabelSource,
  type PoolSource,
  type VigilProvider,
} from 'vigil-off-chain'
import type { Network } from './types'

export const PROVIDER_STORAGE_KEY = 'vigil.provider.v1'

export type ProviderConfig =
  | { kind: 'blockfrost'; projectId: string }
  | { kind: 'koios'; url?: string; token?: string }
  | { kind: 'blockfrost-url'; url: string }
  | { kind: 'yaci'; url: string }

export const KOIOS_PUBLIC_URLS: Record<Network, string> = {
  mainnet: 'https://api.koios.rest/api/v1',
  preprod: 'https://preprod.koios.rest/api/v1',
  preview: 'https://preview.koios.rest/api/v1',
}

const KOIOS_NETWORK_BY_URL: Record<string, 'api' | 'preprod' | 'preview'> = {
  'https://api.koios.rest/api/v1': 'api',
  'https://preprod.koios.rest/api/v1': 'preprod',
  'https://preview.koios.rest/api/v1': 'preview',
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface EnvLike {
  VITE_INDEXER_URL?: string
  VITE_BLOCKFROST_PROJECT_ID?: string
  VITE_BLOCKFROST_URL?: string
  VITE_KOIOS_URL?: string
  VITE_KOIOS_TOKEN?: string
}

function browserStorage(): StorageLike | undefined {
  return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : undefined
}

export function loadStoredProvider(storage: StorageLike | undefined = browserStorage()): ProviderConfig | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(PROVIDER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ProviderConfig> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.kind === 'blockfrost' && typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      return { kind: 'blockfrost', projectId: parsed.projectId.trim() }
    }
    if (parsed.kind === 'koios') {
      const url = typeof parsed.url === 'string' && parsed.url.trim() ? parsed.url.trim() : undefined
      const token = typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : undefined
      return { kind: 'koios', url, token }
    }
    if (parsed.kind === 'blockfrost-url' && typeof parsed.url === 'string' && parsed.url.trim()) {
      return { kind: 'blockfrost-url', url: parsed.url.trim() }
    }
    if (parsed.kind === 'yaci' && typeof parsed.url === 'string' && parsed.url.trim()) {
      return { kind: 'yaci', url: parsed.url.trim() }
    }
    return null
  } catch {
    return null
  }
}

export function saveStoredProvider(
  config: ProviderConfig,
  storage: StorageLike | undefined = browserStorage(),
): void {
  storage?.setItem(PROVIDER_STORAGE_KEY, JSON.stringify(config))
}

export function clearStoredProvider(storage: StorageLike | undefined = browserStorage()): void {
  storage?.removeItem(PROVIDER_STORAGE_KEY)
}

export function loadEnvProvider(env: EnvLike = import.meta.env as EnvLike): ProviderConfig | null {
  const indexerUrl = (env.VITE_INDEXER_URL ?? '').trim()
  if (indexerUrl) return { kind: 'yaci', url: indexerUrl }
  const projectId = (env.VITE_BLOCKFROST_PROJECT_ID ?? '').trim()
  if (projectId) return { kind: 'blockfrost', projectId }
  const bfUrl = (env.VITE_BLOCKFROST_URL ?? '').trim()
  if (bfUrl) return { kind: 'blockfrost-url', url: bfUrl }
  const koiosUrl = (env.VITE_KOIOS_URL ?? '').trim()
  const koiosToken = (env.VITE_KOIOS_TOKEN ?? '').trim()
  if (koiosUrl || koiosToken) {
    return { kind: 'koios', url: koiosUrl || undefined, token: koiosToken || undefined }
  }
  return null
}

export function resolveProvider(
  storage: StorageLike | undefined = browserStorage(),
  env?: EnvLike,
): ProviderConfig | null {
  return loadStoredProvider(storage) ?? loadEnvProvider(env)
}

export function providerLabel(config: ProviderConfig | null): string {
  if (!config) return 'Not configured'
  switch (config.kind) {
    case 'blockfrost': return 'Blockfrost'
    case 'blockfrost-url': return 'Blockfrost (URL)'
    case 'koios': return 'Koios'
    case 'yaci': return 'Yaci devnet'
  }
}

export function koiosBaseUrl(config: Extract<ProviderConfig, { kind: 'koios' }>, network: Network): string {
  return (config.url || KOIOS_PUBLIC_URLS[network]).replace(/\/+$/, '')
}

export function createChainProvider(config: ProviderConfig, network: Network): VigilProvider {
  if (config.kind === 'yaci') {
    return new YaciProvider(config.url)
  }
  if (config.kind === 'blockfrost') {
    if (!config.projectId.startsWith(network)) {
      throw new Error(`Blockfrost project id must match network "${network}".`)
    }
    return new BlockfrostProvider(config.projectId)
  }
  if (config.kind === 'blockfrost-url') {
    return new BlockfrostProvider(config.url)
  }
  const url = koiosBaseUrl(config, network)
  const publicNet = KOIOS_NETWORK_BY_URL[url]
  if (publicNet) {
    return config.token ? new KoiosProvider(publicNet, config.token) : new KoiosProvider(publicNet)
  }
  if (config.token) {
    const KoiosUrlCtor = KoiosProvider as unknown as new (baseUrl: string, token: string) => KoiosProvider
    return new KoiosUrlCtor(url, config.token)
  }
  const provider = new KoiosProvider(url)
  // MeshJS 2.0.1 sends `Authorization: Bearer undefined` on custom-URL KoiosProvider without token.
  const headers = (
    provider as unknown as { _axiosInstance?: { defaults?: { headers?: Record<string, unknown> } } }
  )._axiosInstance?.defaults?.headers
  if (headers?.Authorization === 'Bearer undefined') {
    delete headers.Authorization
  }
  return provider
}

export function createBrowserPoolSource(
  config: ProviderConfig,
  network: Network,
  fetchImpl?: typeof fetch,
): PoolSource | null {
  if (config.kind === 'yaci') return null
  if (config.kind === 'koios') {
    return koiosPoolSource(koiosBaseUrl(config, network), config.token, { network, fetch: fetchImpl })
  }
  if (config.kind === 'blockfrost') {
    return blockfrostPoolSource(`https://cardano-${network}.blockfrost.io/api/v0`, config.projectId, {
      network,
      fetch: fetchImpl,
    })
  }
  return blockfrostPoolSource(config.url, undefined, { network, fetch: fetchImpl })
}

export function createBrowserMetadataSource(
  config: ProviderConfig,
  network: Network,
): MetadataLabelSource {
  if (config.kind === 'yaci') return { kind: 'yaci', url: config.url }
  if (config.kind === 'koios') {
    return { kind: 'koios', url: koiosBaseUrl(config, network), token: config.token }
  }
  if (config.kind === 'blockfrost') {
    return {
      kind: 'blockfrost',
      url: `https://cardano-${network}.blockfrost.io/api/v0`,
      projectId: config.projectId,
    }
  }
  return { kind: 'blockfrost', url: config.url }
}

/** Redact network/unreachable errors into a message naming only the provider kind (never a URL or key). */
export function formatBrowserProviderError(err: unknown, config: ProviderConfig | null): Error {
  const raw = err instanceof Error ? err.message : String(err)
  const lower = raw.toLowerCase()
  if (
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('network error') ||
    lower.includes('xmlhttprequest is not defined') ||
    lower.includes('request timed out') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return new Error(`Could not reach ${providerLabel(config)} provider. Check your provider settings.`, {
      cause: err,
    })
  }
  return err instanceof Error ? err : new Error(raw)
}

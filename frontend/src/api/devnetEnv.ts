// Lightweight zero-MeshJS helper for landing and /how pages so they never pull
// `@meshsdk/core` or `vigil-off-chain` into the initial landing chunk.
import rawDeployment from '../deployment.json'
import type { Network } from './types'

declare const __VIGIL_ROOT_INDEXER_URL__: string | undefined
declare const __VIGIL_DEVNET_SERVICE_URL__: string | undefined

export interface LightNetworkInfo {
  network: Network
  isDevnet: boolean
  devnetServiceUrl: string | null
}

export interface DevnetRuntimeInfo {
  epochLengthSec?: number
  cooldownEpochs?: number
}

export function getLightNetworkInfo(): LightNetworkInfo {
  const network = (rawDeployment as { network?: Network }).network ?? 'preprod'
  const env = import.meta.env as { VITE_INDEXER_URL?: string }
  let rootIndexer = ''
  let builtSvc = ''
  try {
    if (typeof __VIGIL_ROOT_INDEXER_URL__ === 'string') rootIndexer = __VIGIL_ROOT_INDEXER_URL__.trim()
    if (typeof __VIGIL_DEVNET_SERVICE_URL__ === 'string') builtSvc = __VIGIL_DEVNET_SERVICE_URL__.trim()
  } catch {
    // not defined outside Vite
  }
  const indexerUrl = (env.VITE_INDEXER_URL ?? '').trim() || rootIndexer
  const isDevnet = indexerUrl !== ''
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

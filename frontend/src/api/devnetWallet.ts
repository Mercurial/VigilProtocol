// Built-in browser key wallet for a local loopback Yaci devnet only.
// Dynamically imported only in dev/local-devnet runs so production preprod builds
// never bundle this module or MeshWallet. Refuses to construct off a local devnet.
import { MeshWallet } from '@meshsdk/core'
import type { VigilProvider } from 'vigil-off-chain'
import type { ConnectedWallet } from './live'
import {
  DEVNET_UNREACHABLE_MESSAGE,
  isLocalDevnetProvider,
  type ProviderConfig,
  type StorageLike,
} from './provider'

export const DEVNET_WALLET_ID = 'vigil-devnet'
export const DEVNET_WALLET_LABEL = 'Devnet wallet (test keys, this machine only)'
export const DEVNET_WALLET_SHORT_NAME = 'Devnet wallet'
export const DEVNET_WALLET_STORAGE_KEY = 'vigil.devnet.wallet.v1'
export const DEFAULT_DEVNET_TOPUP_ADA = 10_000

export interface DevnetWalletHandle {
  wallet: ConnectedWallet
  address: string
  topUp(ada?: number): Promise<void>
}

export interface CreateDevnetWalletOptions {
  config: ProviderConfig | null
  provider: VigilProvider
  storage?: StorageLike
  /** Devnet service base URL (e.g. `/devnet-api`), used for `POST /topup`. */
  devnetServiceUrl?: string | null
  fetch?: typeof fetch
  initialTopUpAda?: number
}

function loadStoredMnemonic(storage: StorageLike | undefined): string[] | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(DEVNET_WALLET_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed) && parsed.length >= 12 && parsed.every((w) => typeof w === 'string' && w.trim())) {
      return parsed
    }
  } catch {
    // ignore corrupt stored value
  }
  return null
}

function saveStoredMnemonic(storage: StorageLike | undefined, words: string[]): void {
  // Stored under a devnet-only key; never logged or displayed anywhere.
  try {
    storage?.setItem(DEVNET_WALLET_STORAGE_KEY, JSON.stringify(words))
  } catch {
    // ignore quota errors
  }
}

async function readAddressLovelace(provider: VigilProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address).catch(() => [])
  return utxos.reduce((sum, u) => {
    const coin = u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0'
    return sum + BigInt(coin)
  }, 0n)
}

// Must outlast devnet-service's 30s faucet timeout plus its one retry on 5xx.
const TOPUP_REQUEST_TIMEOUT_MS = 65_000

async function requestTopUp(
  address: string,
  ada: number,
  devnetServiceUrl: string | null | undefined,
  fetchImpl: typeof fetch,
): Promise<void> {
  if (!devnetServiceUrl) {
    throw new Error(DEVNET_UNREACHABLE_MESSAGE)
  }
  const amount = Math.round(ada)
  let res: Response
  try {
    res = await fetchImpl(`${devnetServiceUrl.replace(/\/+$/, '')}/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, ada: amount }),
      signal: AbortSignal.timeout(TOPUP_REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new Error(DEVNET_UNREACHABLE_MESSAGE)
  }
  if (res.ok) return
  if (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
    throw new Error(DEVNET_UNREACHABLE_MESSAGE)
  }
  const text = await res.text().catch(() => '')
  throw new Error(`Devnet top-up failed (HTTP ${res.status}): ${text || 'faucet unavailable'}`)
}

async function waitForBalanceAtLeast(
  provider: VigilProvider,
  address: string,
  target: bigint,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await readAddressLovelace(provider, address)) >= target) return
    await new Promise<void>((r) => setTimeout(r, 1_000))
  }
  throw new Error('Timed out waiting for devnet test ADA top-up to appear on chain.')
}

/**
 * Construct the built-in browser key wallet for a local loopback Yaci devnet.
 * Throws unconditionally unless `config` is a loopback or dev-proxied `yaci` provider.
 */
export async function createDevnetWallet(options: CreateDevnetWalletOptions): Promise<DevnetWalletHandle> {
  if (!isLocalDevnetProvider(options.config)) {
    throw new Error('Devnet wallet is only available on a local Yaci devnet.')
  }

  const fetchImpl = options.fetch ?? globalThis.fetch
  const stored = loadStoredMnemonic(options.storage)
  const brewed = stored ?? (() => {
    const raw = MeshWallet.brew()
    return Array.isArray(raw) ? raw : String(raw).trim().split(/\s+/)
  })()

  const meshWallet = new MeshWallet({
    networkId: 0,
    fetcher: options.provider,
    submitter: options.provider,
    key: { type: 'mnemonic', words: brewed },
  })
  await meshWallet.init()
  const address = await meshWallet.getChangeAddress()

  const topUp = async (ada = DEFAULT_DEVNET_TOPUP_ADA): Promise<void> => {
    const before = await readAddressLovelace(options.provider, address)
    const target = before + BigInt(Math.round(ada)) * 1_000_000n
    await requestTopUp(address, ada, options.devnetServiceUrl, fetchImpl)
    await waitForBalanceAtLeast(options.provider, address, target)
  }

  // Auto-fund a fresh or empty devnet wallet with 10,000 test ADA on first connect.
  // Persist a newly brewed mnemonic only after initial funding succeeds so a dead
  // devnet never leaves an unused seed in localStorage.
  const initialAda = options.initialTopUpAda ?? DEFAULT_DEVNET_TOPUP_ADA
  if (initialAda > 0) {
    const current = await readAddressLovelace(options.provider, address)
    if (current < 10_000_000n) {
      await topUp(initialAda)
    }
  }
  if (!stored) {
    saveStoredMnemonic(options.storage, brewed)
  }

  // Query `options.provider` directly for UTxOs/balance rather than MeshWallet's 10s cache
  // so balances and UTxOs update immediately after confirmations and top-ups.
  const wallet: ConnectedWallet = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => address,
    getLovelace: async () => (await readAddressLovelace(options.provider, address)).toString(),
    getUtxos: async () => options.provider.fetchAddressUTxOs(address),
    signTx: async (tx: string, partialSign?: boolean) => meshWallet.signTx(tx, partialSign),
    submitTx: async (tx: string) => options.provider.submitTx(tx),
  }

  return { wallet, address, topUp }
}

// Built-in browser key wallet for a local Yaci devnet only.
// Dynamically imported only when the active provider kind is `yaci`, so preprod
// visitors never download or execute this module. Refuses to construct off devnet.
import { MeshWallet } from '@meshsdk/core'
import type { VigilProvider } from 'vigil-off-chain'
import type { ConnectedWallet } from './live'
import type { ProviderConfig, StorageLike } from './provider'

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
  /** Fallback Yaci admin base URL (e.g. `/yaci-admin`), used if devnet service is absent. */
  yaciAdminUrl?: string | null
  fetch?: typeof fetch
  initialTopUpAda?: number
}

function loadOrCreateMnemonic(storage: StorageLike | undefined): string[] {
  if (storage) {
    try {
      const raw = storage.getItem(DEVNET_WALLET_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed) && parsed.length >= 12 && parsed.every((w) => typeof w === 'string' && w.trim())) {
          return parsed
        }
      }
    } catch {
      // fall through to brew fresh devnet mnemonic
    }
  }
  const brewed = MeshWallet.brew()
  const words = Array.isArray(brewed) ? brewed : String(brewed).trim().split(/\s+/)
  // Stored under a devnet-only key; never logged or displayed anywhere.
  try {
    storage?.setItem(DEVNET_WALLET_STORAGE_KEY, JSON.stringify(words))
  } catch {
    // ignore quota errors
  }
  return words
}

async function readAddressLovelace(provider: VigilProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address).catch(() => [])
  return utxos.reduce((sum, u) => {
    const coin = u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0'
    return sum + BigInt(coin)
  }, 0n)
}

async function requestTopUp(
  address: string,
  ada: number,
  devnetServiceUrl: string | null | undefined,
  yaciAdminUrl: string | null | undefined,
  fetchImpl: typeof fetch,
): Promise<void> {
  const amount = Math.round(ada)
  if (devnetServiceUrl) {
    const res = await fetchImpl(`${devnetServiceUrl.replace(/\/+$/, '')}/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, ada: amount }),
    })
    if (res.ok) return
    const text = await res.text().catch(() => '')
    throw new Error(`Devnet top-up failed (HTTP ${res.status}): ${text || 'faucet unavailable'}`)
  }
  const adminBase = (yaciAdminUrl || '/yaci-admin').replace(/\/+$/, '')
  const res = await fetchImpl(`${adminBase}/local-cluster/api/addresses/topup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, adaAmount: amount }),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Devnet faucet failed (HTTP ${res.status}): ${text || 'faucet unavailable'}`)
  }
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
 * Construct the built-in browser key wallet for a local Yaci devnet.
 * Throws unconditionally if `config.kind !== 'yaci'`.
 */
export async function createDevnetWallet(options: CreateDevnetWalletOptions): Promise<DevnetWalletHandle> {
  if (options.config?.kind !== 'yaci') {
    throw new Error('Devnet wallet is only available on a local Yaci devnet.')
  }

  const fetchImpl = options.fetch ?? globalThis.fetch
  const words = loadOrCreateMnemonic(options.storage)
  const meshWallet = new MeshWallet({
    networkId: 0,
    fetcher: options.provider,
    submitter: options.provider,
    key: { type: 'mnemonic', words },
  })
  await meshWallet.init()
  const address = await meshWallet.getChangeAddress()

  const topUp = async (ada = DEFAULT_DEVNET_TOPUP_ADA): Promise<void> => {
    const before = await readAddressLovelace(options.provider, address)
    const target = before + BigInt(Math.round(ada)) * 1_000_000n
    await requestTopUp(address, ada, options.devnetServiceUrl, options.yaciAdminUrl, fetchImpl)
    await waitForBalanceAtLeast(options.provider, address, target)
  }

  // Auto-fund a fresh or empty devnet wallet with 10,000 test ADA on first connect.
  const initialAda = options.initialTopUpAda ?? DEFAULT_DEVNET_TOPUP_ADA
  if (initialAda > 0) {
    const current = await readAddressLovelace(options.provider, address)
    if (current < 10_000_000n) {
      await topUp(initialAda)
    }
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

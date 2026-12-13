// Live implementation of VigilApi backed by `vigil-off-chain` and MeshJS `BrowserWallet`.
// Imports only the browser-safe root entry of `vigil-off-chain` (never `vigil-off-chain/node`).
import {
  BrowserWallet,
  type BuiltTx as MeshBuiltTx,
  cst,
  customNetwork,
  deserializeAddress,
  KoiosProvider,
  minCoin,
  type NetworkInput,
  output,
  serializeRewardAddress,
  type TxWallet,
} from '@meshsdk/core'
import { credentialToData } from '@contracts-library/meshjs'
import {
  Account as VigilAccount,
  type AccountParams,
  type AccountStatus,
  canonicalPoolId,
  checkPoolEligibility,
  decideRebalance,
  decodeSettings,
  decodeVigilMetadata,
  DEFAULT_OPTIMIZER_THRESHOLDS,
  DEVNET_COOLDOWN_EPOCHS,
  type DevnetPublicConfig,
  epochsPerYearForNetwork,
  extractLastMoveEpochs,
  fetchAccountStatus,
  fetchLatestBlock,
  fetchVigilMetadataEntries,
  findSettingsUtxo,
  formatDecision,
  formatIneligibility,
  hasNoRecentBlocks,
  hasBundledBlueprint,
  type MetadataLabelSource,
  type PoolMetrics,
  type PoolSource,
  type RawMetadataEntry,
  scorePool,
  type SerializedSimPool,
  settingsRefFor,
  type SimPoolState,
  type SimulatorPoolsResponse,
  type VigilConfig,
  type VigilProvider,
} from 'vigil-off-chain'
import {
  defaultDeployment,
  isDeploymentConfigured,
  networkIdFor,
  type VigilDeployment,
} from './deployment'
import {
  blockfrostBaseUrl,
  createBrowserMetadataSource,
  createBrowserPoolSource,
  createChainProvider,
  createRetryFetch,
  devnetServiceUrlFromEnv,
  EPOCH_REWARD_CHANGED_MESSAGE,
  extractErrorDetail,
  formatBrowserProviderError,
  FUNDS_CHANGED_MESSAGE,
  isEpochRewardSubmitError,
  isInputsSpentError,
  isLocalDevnetProvider,
  isRecognisedLedgerRejection,
  isTimeoutError,
  koiosBaseUrl,
  PROVIDER_TROUBLE_MESSAGE,
  type ProviderConfig,
  providerLabel,
  type RateLimitRetryOptions,
  resolveProvider,
  readAddressLovelace,
  RECLAIM_BALANCE_CHANGED_MESSAGE,
  REVIEW_EXPIRED_MESSAGE,
  safeErrorMessage,
  type StorageLike,
} from './provider'
import {
  type ActivityItem,
  type Advice,
  type BuiltTx,
  type DepositTarget,
  type BuildTxOptions,
  createSubmitUncertainError,
  DEVNET_OPEN_REVIEW_EXPIRED,
  EPOCH_REWARD_CHANGED,
  type EpochTiming,
  type Network,
  type PendingTx,
  type Pool,
  type PoolGroup,
  type PoolHealth,
  REVIEW_EXPIRED,
  type RewardEpoch,
  type SetupStatus,
  TX_REJECTED,
  type TxKind,
  type TxResult,
  type VigilApi,
  type WalletInfo,
  type WalletSession,
} from './types'
import { defaultEpochLengthSec } from '../lib/format'

const DEVNET_WALLET_ID = 'vigil-devnet'
const DEVNET_WALLET_LABEL = 'Devnet wallet (test keys, this machine only)'

const WALLET_STORAGE_KEY = 'vigil.wallet.v1'
const PENDING_STORAGE_KEY = 'vigil.pending.v1'
const CONFIRMED_STORAGE_KEY = 'vigil.confirmed.v1'
const MAX_CONFIRMED_STORED = 20
const DEFAULT_FETCH_TIMEOUT_MS = 15_000
const DEFAULT_LOAD_TIMEOUT_MS = 30_000
const DEFAULT_CACHE_TTL_MS = 60_000
const CONFIRM_TIMEOUT_MS = 180_000
const CONFIRM_INTERVAL_MS = 2_000

export type ConnectedWallet = TxWallet & {
  getNetworkId(): Promise<number>
  getChangeAddress(): Promise<string>
  getLovelace(): Promise<string>
}

export interface WalletBridge {
  listWallets(): Promise<WalletInfo[]>
  enable(walletId: string): Promise<ConnectedWallet>
  isEnabled(walletId: string): Promise<boolean>
}

type CardanoWindow = Window & {
  cardano?: Record<string, { isEnabled?: () => Promise<boolean> }>
}

const defaultWalletBridge: WalletBridge = {
  async listWallets() {
    if (typeof window === 'undefined') return []
    const installed = BrowserWallet.getInstalledWallets()
    return installed.map((w) => ({ id: w.id, name: w.name }))
  },
  async enable(walletId: string) {
    return BrowserWallet.enable(walletId)
  },
  async isEnabled(walletId: string) {
    if (typeof window === 'undefined') return false
    const api = (window as CardanoWindow).cardano?.[walletId]
    if (!api || typeof api.isEnabled !== 'function') return false
    try {
      return await api.isEnabled()
    } catch {
      return false
    }
  },
}

export interface LiveApiDeps {
  deployment?: VigilDeployment
  getProviderConfig?: () => ProviderConfig | null
  createProvider?: (config: ProviderConfig, network: Network) => VigilProvider
  createPoolSource?: (config: ProviderConfig, network: Network) => PoolSource | null
  createMetadataSource?: (config: ProviderConfig, network: Network) => MetadataLabelSource
  /** Optional devnet service base URL override (defaults to Vite `/devnet-api` when running on devnet). */
  devnetServiceUrl?: string | null
  walletBridge?: WalletBridge
  storage?: StorageLike
  fetch?: typeof fetch
  rateLimitRetry?: RateLimitRetryOptions
  networkInput?: NetworkInput
  confirmIntervalMs?: number
  confirmTimeoutMs?: number
  submitTimeoutMs?: number
  cacheTtlMs?: number
  loadTimeoutMs?: number
  now?: () => number
}

function loadConfirmedTxs(storage: StorageLike | undefined): Set<string> {
  const set = new Set<string>()
  if (!storage) return set
  try {
    const raw = storage.getItem(CONFIRMED_STORAGE_KEY)
    if (!raw) return set
    const list = JSON.parse(raw)
    if (Array.isArray(list)) {
      for (const h of list) {
        if (typeof h === 'string' && h) set.add(h)
      }
    }
  } catch {
    // ignore corrupt storage
  }
  return set
}

function saveConfirmedTxs(storage: StorageLike | undefined, set: Set<string>): void {
  if (!storage) return
  try {
    storage.setItem(CONFIRMED_STORAGE_KEY, JSON.stringify([...set].slice(-MAX_CONFIRMED_STORED)))
  } catch {
    // ignore storage quota errors
  }
}

function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return promise
  let timer: ReturnType<typeof setTimeout> | undefined
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
  })
  return Promise.race([promise, guard]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

function browserStorage(): StorageLike | undefined {
  return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : undefined
}

function shortPoolId(poolId: string): string {
  return poolId.length > 14 ? `${poolId.slice(0, 8)}…${poolId.slice(-4)}` : poolId
}

const DEFAULT_GROUP_RULE = 'Curated pools watched by Vigil, ranked by recent delegator return.'
const GROUP_RULES = new Map<string, string>([
  ['core', "Vigil's default list of curated pools, ranked by recent delegator return."],
  ['solo', 'Pools run by single-pool operators, ranked by recent delegator return.'],
  ['green', 'Pools that state they run on renewable energy, ranked by recent delegator return.'],
])

export function groupRuleText(groupId: string): string {
  return GROUP_RULES.get(groupId.trim().toLowerCase()) ?? DEFAULT_GROUP_RULE
}

function formatGroupName(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1)
}

function isWalletDecline(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const obj = err as { code?: unknown; info?: unknown; message?: unknown }
    // CIP-30 TxSignError UserDeclined = 2, DataSignError UserDeclined = 3
    if (obj.code === 2 || obj.code === 3) return true
    const text = `${String(obj.info ?? '')} ${String(obj.message ?? '')}`.toLowerCase()
    if (/declin|reject|cancel|denied|refused/.test(text)) return true
  }
  if (typeof err === 'string' && /declin|reject|cancel|denied|refused/i.test(err)) {
    return true
  }
  return false
}

export function mapPoolMetrics(metrics: PoolMetrics, network: Network): Pool {
  const thresholds = DEFAULT_OPTIMIZER_THRESHOLDS
  const ineligible = checkPoolEligibility(metrics, thresholds)
  const epochsPerYear = epochsPerYearForNetwork(network)

  let health: PoolHealth = 'healthy'
  let ineligibleReason: string | undefined
  if (metrics.retired) {
    health = 'retired'
  } else if (metrics.retiringEpoch !== null) {
    health = 'retiring'
  } else if (ineligible?.code === 'saturated') {
    health = 'saturated'
  } else if (ineligible !== null) {
    health = 'ineligible'
    ineligibleReason = formatIneligibility(ineligible)
  }

  const noRecentBlocks = hasNoRecentBlocks(metrics, thresholds)

  return {
    id: canonicalPoolId(metrics.id),
    ticker: metrics.ticker ?? shortPoolId(metrics.id),
    name: metrics.name ?? metrics.id,
    health,
    saturation: metrics.saturation,
    margin: metrics.margin,
    fixedCost: metrics.fixedCost,
    pledge: metrics.pledge,
    retiringEpoch: metrics.retiringEpoch ?? undefined,
    ineligibleReason,
    annualisedReturn: noRecentBlocks ? Number.NaN : scorePool(metrics),
    history: [...metrics.recent].reverse().map((e) => ({
      epoch: e.epoch,
      blocks: e.blocks,
      activeStake: 0n,
      returnRate: e.delegatorReturn / epochsPerYear,
    })),
  }
}

function outsideGroupPool(poolId: string | null): Pool {
  return {
    id: poolId ?? '',
    ticker: poolId ? shortPoolId(poolId) : 'None',
    name: poolId ?? 'Not delegated',
    health: 'ineligible',
    outsideGroup: true,
    saturation: Number.NaN,
    margin: Number.NaN,
    fixedCost: 0n,
    pledge: 0n,
    ineligibleReason: poolId ? 'not in this group' : 'not delegated',
    history: [],
  }
}

export function rankPools(
  metricsList: readonly PoolMetrics[],
  network: Network,
  producingIds?: ReadonlySet<string>,
): Pool[] {
  const thresholds = DEFAULT_OPTIMIZER_THRESHOLDS
  const scored = metricsList.map((m) => {
    const id = canonicalPoolId(m.id)
    return {
      metrics: m,
      eligible: checkPoolEligibility(m, thresholds) === null,
      producing: producingIds?.has(id) ?? false,
      score: hasNoRecentBlocks(m, thresholds) ? Number.NaN : scorePool(m),
    }
  })
  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1
    if (a.producing !== b.producing) return a.producing ? -1 : 1
    const sa = Number.isFinite(a.score) ? a.score : -Infinity
    const sb = Number.isFinite(b.score) ? b.score : -Infinity
    return sb - sa
  })
  return scored.map((s) => mapPoolMetrics(s.metrics, network))
}

const DEVNET_POOL_METRICS_UNAVAILABLE = 'Devnet pool metrics are unavailable. Start the Vigil devnet service and try again.'

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    if (!res.ok) return { ok: false, status: res.status }
    return { ok: true, data: (await res.json()) as T }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchRewardHistory(
  config: ProviderConfig,
  network: Network,
  rewardAddress: string,
  tickerFor: (poolId: string) => string,
  fetchImpl: typeof fetch,
): Promise<RewardEpoch[]> {
  try {
    if (config.kind === 'koios') {
      const base = koiosBaseUrl(config, network)
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      }
      if (config.token) headers.Authorization = `Bearer ${config.token}`
      const res = await fetchJsonWithTimeout<
        Array<{ rewards?: Array<{ earned_epoch: number; amount: string; pool_id: string }> }>
      >(
        `${base}/account_rewards`,
        { method: 'POST', headers, body: JSON.stringify({ _stake_addresses: [rewardAddress] }) },
        fetchImpl,
      )
      if (!res.ok) return []
      const rows = res.data[0]?.rewards ?? []
      return aggregateRewardRows(
        rows.map((r) => ({ epoch: Number(r.earned_epoch), amount: BigInt(r.amount), poolId: r.pool_id })),
        tickerFor,
      )
    }

    const base = blockfrostBaseUrl(config, network)
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (config.kind === 'blockfrost') headers.project_id = config.projectId
    const res = await fetchJsonWithTimeout<
      Array<{ epoch: number; amount: string; pool_id: string }>
    >(
      `${base}/accounts/${encodeURIComponent(rewardAddress)}/rewards?count=20&order=desc`,
      { method: 'GET', headers },
      fetchImpl,
    )
    if (!res.ok) return []
    return aggregateRewardRows(
      res.data.map((r) => ({ epoch: Number(r.epoch), amount: BigInt(r.amount), poolId: r.pool_id })),
      tickerFor,
    )
  } catch {
    return []
  }
}

function aggregateRewardRows(
  rows: Array<{ epoch: number; amount: bigint; poolId: string }>,
  tickerFor: (poolId: string) => string,
): RewardEpoch[] {
  const byEpoch = new Map<number, { lovelace: bigint; pool: string }>()
  for (const row of rows) {
    if (!Number.isFinite(row.epoch) || row.amount < 0n) continue
    const prev = byEpoch.get(row.epoch)
    const pool = row.poolId ? tickerFor(canonicalPoolId(row.poolId)) : '—'
    if (prev) {
      prev.lovelace += row.amount
    } else {
      byEpoch.set(row.epoch, { lovelace: row.amount, pool })
    }
  }
  return [...byEpoch.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-20)
    .map(([epoch, v]) => ({ epoch, lovelace: v.lovelace, pool: v.pool }))
}

interface MatchedAccount {
  account: VigilAccount
  params: AccountParams
  groupId: string
  status: AccountStatus
  baseLovelace: bigint
  closed: boolean
}

export function createLiveApi(deps: LiveApiDeps = {}): VigilApi {
  const staticDeployment = deps.deployment ?? defaultDeployment
  const storage = deps.storage ?? browserStorage()
  const walletBridge = deps.walletBridge ?? defaultWalletBridge
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const retryFetch = createRetryFetch(fetchImpl, deps.rateLimitRetry)
  const now = deps.now ?? Date.now
  const confirmIntervalMs = deps.confirmIntervalMs ?? CONFIRM_INTERVAL_MS
  const confirmTimeoutMs = deps.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS
  const submitTimeoutMs = deps.submitTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const loadTimeoutMs = deps.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS

  let devnetConfig: DevnetPublicConfig | null = null
  let devnetConfigLoaded = false
  let devnetConfigPromise: Promise<void> | null = null
  let resolvedDevnetNetwork: NetworkInput | null = null
  let activeDevnetTopUp: ((ada?: number) => Promise<void>) | null = null
  const devnetPoolMeta = new Map<string, { ticker: string; name: string; producing: boolean }>()

  function activeDeployment(): VigilDeployment {
    if (!deps.deployment && currentProviderConfig()?.kind === 'yaci' && devnetConfig?.deployment) {
      return devnetConfig.deployment
    }
    return staticDeployment
  }

  function activeNetworkId(): 0 | 1 {
    return networkIdFor(activeDeployment().network)
  }

  function activeEpochLengthSec(): number {
    if (currentProviderConfig()?.kind === 'yaci') {
      return devnetConfig?.epochLengthSec ?? 60
    }
    return defaultEpochLengthSec(activeDeployment().network)
  }

  function resolveDevnetServiceUrl(config: ProviderConfig | null): string | null {
    if (!isLocalDevnetProvider(config)) return null
    if (deps.devnetServiceUrl !== undefined) return deps.devnetServiceUrl
    return devnetServiceUrlFromEnv()
  }

  async function loadDevnetConfigIfNeeded(config: ProviderConfig | null): Promise<void> {
    if (!isLocalDevnetProvider(config) || deps.deployment) return
    const svcUrl = resolveDevnetServiceUrl(config)
    if (!svcUrl) return
    if (devnetConfigLoaded) return
    if (!devnetConfigPromise) {
      devnetConfigPromise = (async () => {
        try {
          const res = await fetchJsonWithTimeout<DevnetPublicConfig>(
            `${svcUrl}/config`,
            { method: 'GET', headers: { Accept: 'application/json' } },
            fetchImpl,
            5_000,
          )
          if (res.ok && res.data?.isDevnet && res.data.deployment) {
            devnetConfig = res.data
            devnetPoolMeta.clear()
            for (const p of res.data.pools ?? []) {
              devnetPoolMeta.set(canonicalPoolId(p.id), {
                ticker: p.ticker,
                name: p.name,
                producing: Boolean(p.producing),
              })
            }
          }
        } catch {
          // Devnet service not running (e.g. plain `just -f devnet/Justfile dev`); degrade cleanly.
        } finally {
          devnetConfigLoaded = true
          devnetConfigPromise = null
        }
      })()
    }
    await devnetConfigPromise
  }

  async function resolveNetworkInput(provider: VigilProvider, config: ProviderConfig): Promise<NetworkInput> {
    if (deps.networkInput) return deps.networkInput
    if (config.kind !== 'yaci') return activeDeployment().network
    if (resolvedDevnetNetwork) return resolvedDevnetNetwork
    try {
      const block = await readLatestBlock(provider)
      const slot = Number(block.slot)
      const time = Number(block.time)
      const slotLengthMs = (devnetConfig?.slotLengthSec ?? 1) * 1000
      const epochLength = Math.round(activeEpochLengthSec() / (slotLengthMs / 1000))
      if (Number.isFinite(slot) && Number.isFinite(time)) {
        resolvedDevnetNetwork = customNetwork({
          name: 'devnet',
          magic: 42,
          systemStart: time * 1000 - slot * slotLengthMs,
          slotLengthMs,
          epochLength,
        })
        return resolvedDevnetNetwork
      }
    } catch {
      // fall back to testnet network config
    }
    return activeDeployment().network
  }

  let activeWallet: { id: string; name: string; wallet: ConnectedWallet } | null = null
  let cachedProviderKey: string | null = null
  let cachedProvider: VigilProvider | null = null
  let lastMatched: { owner: string; match: MatchedAccount } | null = null
  type WalletIdentity = Pick<WalletSession, 'walletId' | 'network' | 'address'>
  const sessionKey = (s: WalletIdentity) => JSON.stringify([s.walletId, s.network, s.address])
  const matchedFor = (s: WalletIdentity) => lastMatched?.owner === sessionKey(s) ? lastMatched.match : null
  let walletReadSeq = 0
  let lastWalletRead = 0
  let lastSession: WalletSession | null = null
  let preparedTx: { key: string; built: MeshBuiltTx; gen: number; devnetOpen: boolean } | null = null
  let buildSeq = 0
  const spentByTx = new Map<string, Set<string>>()
  const uncertainTxs = new Set<string>()
  const confirmedTxs = loadConfirmedTxs(storage)

  // Shared in-flight deduplication and short-lived cache for chain reads.
  // Generation counters prevent an in-flight read started before invalidation from caching stale data.
  const cacheValues = new Map<string, { value: unknown; expiresAt: number }>()
  const inFlight = new Map<string, Promise<unknown>>()
  let globalCacheGen = 0
  let acctCacheGen = 0

  function genFor(key: string): number {
    return key.startsWith('acct:') ? globalCacheGen + acctCacheGen : globalCacheGen
  }

  function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (cacheTtlMs > 0) {
      const hit = cacheValues.get(key)
      if (hit && hit.expiresAt > now()) return Promise.resolve(hit.value as T)
    }
    const existing = inFlight.get(key)
    if (existing) return existing as Promise<T>
    const startGen = genFor(key)
    const promise: Promise<T> = fn().then(
      (value) => {
        if (inFlight.get(key) === promise) inFlight.delete(key)
        if (cacheTtlMs > 0 && genFor(key) === startGen) {
          cacheValues.set(key, { value, expiresAt: now() + cacheTtlMs })
        }
        return value
      },
      (err) => {
        if (inFlight.get(key) === promise) inFlight.delete(key)
        throw err
      },
    )
    inFlight.set(key, promise)
    return promise
  }

  function clearCache(): void {
    globalCacheGen++
    cacheValues.clear()
    inFlight.clear()
    lastMatched = null
  }

  function clearAccountCache(): void {
    acctCacheGen++
    for (const k of cacheValues.keys()) {
      if (k.startsWith('acct:')) cacheValues.delete(k)
    }
    for (const k of inFlight.keys()) {
      if (k.startsWith('acct:')) inFlight.delete(k)
    }
    lastMatched = null
  }

  function markConfirmed(txHash: string): void {
    confirmedTxs.add(txHash)
    saveConfirmedTxs(storage, confirmedTxs)
    spentByTx.delete(txHash)
    uncertainTxs.delete(txHash)
    storage?.removeItem(PENDING_STORAGE_KEY)
  }

  function currentProviderConfig(): ProviderConfig | null {
    return deps.getProviderConfig ? deps.getProviderConfig() : resolveProvider(storage)
  }

  function requireReady(): { config: ProviderConfig; provider: VigilProvider } {
    const dep = activeDeployment()
    if (!isDeploymentConfigured(dep)) {
      throw new Error(`Vigil is not deployed on ${dep.network} yet.`)
    }
    if (!hasBundledBlueprint()) {
      throw new Error('On-chain blueprint is missing. Run `just build` first.')
    }
    const config = currentProviderConfig()
    if (!config) {
      throw new Error('No chain provider configured. Open Provider settings to add Demeter, Blockfrost, or Koios.')
    }
    const key = JSON.stringify(config)
    if (cachedProvider && cachedProviderKey === key) {
      return { config, provider: cachedProvider }
    }
    clearCache()
    resolvedDevnetNetwork = null
    const provider = deps.createProvider
      ? deps.createProvider(config, dep.network)
      : createChainProvider(config, dep.network, undefined, deps.rateLimitRetry)
    cachedProvider = provider
    cachedProviderKey = key
    return { config, provider }
  }

  function getPoolSource(config: ProviderConfig): PoolSource | null {
    const dep = activeDeployment()
    if (deps.createPoolSource) return deps.createPoolSource(config, dep.network)
    const svcUrl = resolveDevnetServiceUrl(config)
    if (config.kind === 'yaci' && !svcUrl) return null
    return createBrowserPoolSource(config, dep.network, fetchImpl, undefined, deps.rateLimitRetry, svcUrl)
  }

  function getMetadataSource(config: ProviderConfig): MetadataLabelSource {
    const dep = activeDeployment()
    return deps.createMetadataSource
      ? deps.createMetadataSource(config, dep.network)
      : createBrowserMetadataSource(config, dep.network)
  }

  async function readSettings(provider: VigilProvider, config: ProviderConfig): Promise<VigilConfig> {
    return cached('settings', async () => {
      const dep = activeDeployment()
      const ref = settingsRefFor(dep, activeNetworkId())
      try {
        const utxo = await findSettingsUtxo(provider, ref)
        if (!utxo?.output.plutusData) {
          throw new Error(`Vigil Settings UTxO not found on ${dep.network}.`)
        }
        return decodeSettings(utxo.output.plutusData).state.config
      } catch (err) {
        throw formatBrowserProviderError(err, config, dep.network)
      }
    })
  }

  async function readLatestBlock(provider: VigilProvider) {
    return cached('latestBlock', () => fetchLatestBlock(provider))
  }

  async function readEpochTiming(provider: VigilProvider, config: ProviderConfig): Promise<EpochTiming | null> {
    if (config.kind !== 'yaci') return null
    const svcUrl = resolveDevnetServiceUrl(config)
    if (svcUrl) {
      try {
        const res = await fetchJsonWithTimeout<{
          epoch?: number
          epochSlot?: number
          epochLengthSec?: number
          indexer?: { state?: EpochTiming['indexerState'] }
        }>(`${svcUrl}/health`, { method: 'GET', headers: { Accept: 'application/json' } }, fetchImpl, 5_000)
        if (res.ok && typeof res.data.epoch === 'number') {
          return {
            epoch: res.data.epoch,
            indexerState: res.data.indexer?.state,
            epochSlot: typeof res.data.epochSlot === 'number' ? res.data.epochSlot : 0,
            epochLengthSec:
              typeof res.data.epochLengthSec === 'number' && res.data.epochLengthSec > 0
                ? res.data.epochLengthSec
                : activeEpochLengthSec(),
            observedAtMs: now(),
          }
        }
      } catch {
        // fall through to latest block
      }
    }
    try {
      const block = (await provider.get('blocks/latest')) as { epoch?: number; epoch_slot?: number }
      if (typeof block?.epoch === 'number') {
        return {
          epoch: block.epoch,
          epochSlot: typeof block.epoch_slot === 'number' ? block.epoch_slot : 0,
          epochLengthSec: activeEpochLengthSec(),
          observedAtMs: now(),
        }
      }
    } catch {
      // best effort
    }
    return null
  }

  async function readProtoParams(provider: VigilProvider, epoch: number) {
    return cached('protoParams', () =>
      // Passing the already-fetched epoch skips KoiosProvider's extra GET /tip call.
      provider.fetchProtocolParameters(provider instanceof KoiosProvider ? epoch : Number.NaN),
    )
  }

  async function fetchGroupMetrics(
    config: ProviderConfig,
    settings: VigilConfig,
    fresh = false,
  ): Promise<{ groups: PoolGroup[]; metricsByGroup: Map<string, PoolMetrics[]>; poolIndex: Map<string, Pool> }> {
    const key = `groupMetrics:${JSON.stringify(settings.groups)}`
    const load = async () => {
      const dep = activeDeployment()
      const metricsByGroup = new Map<string, PoolMetrics[]>()
      const poolIndex = new Map<string, Pool>()
      const groups: PoolGroup[] = []
      const simById = new Map<string, SerializedSimPool>()

      const entries = Object.entries(settings.groups)
      const uniqueIds = [...new Set(entries.flatMap(([, ids]) => ids.map((id) => canonicalPoolId(id))))]
      const byId = new Map<string, PoolMetrics>()
      if (uniqueIds.length > 0) {
        let fetched: PoolMetrics[]
        const svcUrl = !deps.createPoolSource ? resolveDevnetServiceUrl(config) : null
        if (svcUrl) {
          try {
            const res = await fetchJsonWithTimeout<SimulatorPoolsResponse>(
              `${svcUrl}/pools`,
              { method: 'GET', headers: { Accept: 'application/json' } },
              retryFetch,
              DEFAULT_FETCH_TIMEOUT_MS,
            )
            if (!res.ok || !Array.isArray(res.data?.pools)) {
              throw new Error(`Devnet pool simulator /pools failed with HTTP ${res.ok ? 200 : res.status}`)
            }
            for (const row of res.data.pools) simById.set(canonicalPoolId(row.id), row)
            fetched = uniqueIds.map((id) => {
              const row = simById.get(id)
              if (!row) throw new Error('Devnet pool data is incomplete. Try again.')
              return {
                id,
                ticker: row.ticker,
                name: row.name,
                retired: Boolean(row.retired),
                retiringEpoch: row.retiringEpoch,
                saturation: row.saturation,
                margin: row.margin,
                fixedCost: BigInt(row.fixedCost),
                pledge: BigInt(row.pledge),
                pledgeMet: Boolean(row.pledgeMet),
                recent: row.recent,
              }
            })
            for (const [id, row] of simById) {
              devnetPoolMeta.set(id, { ticker: row.ticker, name: row.name, producing: Boolean(row.producing) })
            }
          } catch (err) {
            throw formatBrowserProviderError(err, config, dep.network)
          }
        } else {
          const source = getPoolSource(config)
          if (!source) throw new Error(DEVNET_POOL_METRICS_UNAVAILABLE)
          try {
            fetched = await source.fetchPools(uniqueIds)
          } catch (err) {
            throw formatBrowserProviderError(err, config, dep.network)
          }
        }
        for (const m of fetched) byId.set(canonicalPoolId(m.id), m)
      }

      const producingIds = new Set<string>()
      for (const [id, row] of simById.entries()) {
        if (row.producing) producingIds.add(id)
      }
      for (const [id, meta] of devnetPoolMeta.entries()) {
        if (meta.producing) producingIds.add(id)
      }
      const producingFilter = producingIds.size > 0 ? producingIds : undefined

      for (const [groupId, poolIds] of entries) {
        const metrics = poolIds
          .map((id) => byId.get(canonicalPoolId(id)))
          .filter((m): m is PoolMetrics => m !== undefined)
        metricsByGroup.set(groupId, metrics)
        const ranked = rankPools(metrics, dep.network, producingFilter).map((p) => {
          const sim = simById.get(p.id)
          const meta = devnetPoolMeta.get(p.id)
          if (!sim && !meta) return p
          return {
            ...p,
            ticker: sim?.ticker ?? meta?.ticker ?? p.ticker,
            name: sim?.name ?? meta?.name ?? p.name,
            producing: sim ? Boolean(sim.producing) : meta?.producing,
            simState: sim?.simState,
          }
        })
        for (const p of ranked) poolIndex.set(p.id, p)
        groups.push({
          id: groupId,
          name: formatGroupName(groupId),
          rule: groupRuleText(groupId),
          pools: ranked,
        })
      }

      return { groups, metricsByGroup, poolIndex }
    }
    return fresh ? load() : cached(key, load)
  }

  async function findUserAccount(
    provider: VigilProvider,
    config: ProviderConfig,
    settings: VigilConfig,
    session: WalletIdentity,
  ): Promise<MatchedAccount | null> {
    return cached(`acct:match:${sessionKey(session)}`, async () => {
      const { pubKeyHash } = deserializeAddress(session.address)
      if (!pubKeyHash) return null
      const dep = activeDeployment()
      const netInput = await resolveNetworkInput(provider, config)
      const settingsRef = settingsRefFor(dep, activeNetworkId())
      let closedCandidate: MatchedAccount | null = null

      for (const groupId of Object.keys(settings.groups)) {
        const params: AccountParams = {
          ownerKeyHash: pubKeyHash,
          settingsPolicy: settingsRef.policyId,
          settingsTokenName: settingsRef.tokenName,
          group: groupId,
          feeBps: dep.feeBps,
          treasury: dep.treasury,
        }
        const account = new VigilAccount({
          params,
          provider,
          network: netInput,
          wallet: activeWallet?.wallet,
        })
        const [status, baseLovelace] = await Promise.all([
          account.status(),
          readAddressLovelace(provider, account.baseAddress),
        ])

        if (status.active) {
          return { account, params, groupId, status, baseLovelace, closed: false }
        }
        if (baseLovelace > 0n && closedCandidate === null) {
          closedCandidate = { account, params, groupId, status, baseLovelace, closed: true }
        }
      }
      return closedCandidate
    })
  }

  function walletNetwork(walletNetId: number): Network {
    return walletNetId === activeNetworkId() ? activeDeployment().network : walletNetId === 1 ? 'mainnet' : 'preprod'
  }

  async function readWalletSession(id: string, name: string, wallet: ConnectedWallet): Promise<WalletSession> {
    const seq = ++walletReadSeq
    const [walletNetId, address, lovelaceStr] = await Promise.all([
      wallet.getNetworkId(),
      wallet.getChangeAddress(),
      wallet.getLovelace(),
    ])
    const s: WalletSession = { walletId: id, walletName: name, network: walletNetwork(walletNetId), address, lovelace: BigInt(lovelaceStr) }
    if (activeWallet?.wallet === wallet && seq > lastWalletRead) {
      lastWalletRead = seq
      if (lastSession && sessionKey(lastSession) !== sessionKey(s)) clearAccountCache()
      lastSession = s
    }
    return s
  }

  function normalizeBuildOptions(options?: bigint | BuildTxOptions): BuildTxOptions {
    if (typeof options === 'bigint') return { lovelace: options }
    return options ?? {}
  }

  function preparedKey(kind: TxKind, opts: BuildTxOptions): string {
    if (kind === 'open') return `open:${opts.groupId ?? ''}:${opts.poolId ?? ''}`
    if (kind === 'deposit') {
      const target = opts.depositTarget
      return `deposit:${opts.lovelace ?? ''}:${target ? JSON.stringify([sessionKey(target), target.accountAddress]) : ''}`
    }
    if (kind === 'reclaim') return `reclaim:${opts.lovelace === 'all' ? 'all' : (opts.lovelace?.toString() ?? '')}`
    return kind
  }

  function reviewExpiredError(message = REVIEW_EXPIRED_MESSAGE): Error {
    const e = new Error(message)
    e.name = REVIEW_EXPIRED
    return e
  }

  function requirePrepared(kind: TxKind, opts: BuildTxOptions) {
    const key = preparedKey(kind, opts)
    if (preparedTx && preparedTx.key === key && preparedTx.gen === genFor('acct:')) {
      return preparedTx
    }
    throw reviewExpiredError()
  }

  function maxReclaimInputs(built: MeshBuiltTx) {
    const walletInputs = new Set(built.selectedInputs.map((i) => `${i.txHash}#${i.outputIndex}`))
    return built.inputs.filter((i) => !walletInputs.has(`${i.txHash}#${i.outputIndex}`))
  }

  function reclaimAmounts(built: MeshBuiltTx, requested: BuildTxOptions['lovelace']) {
    if (requested === 'all' || requested === undefined) {
      const grossLovelace = maxReclaimInputs(built).reduce((sum, input) => sum + input.value.lovelace, 0n)
      const netLovelace = built.outputs.reduce((sum, out) => sum + out.value.lovelace, 0n)
        - built.selectedInputs.reduce((sum, input) => sum + input.value.lovelace, 0n)
      if (grossLovelace - built.fee !== netLovelace) throw new Error('Could not verify the withdrawal amounts.')
      return { grossLovelace, netLovelace }
    }
    const grossLovelace = built.outputs.find((out) => out.label === 'reclaim')?.value.lovelace
    if (grossLovelace !== requested) throw new Error('Could not verify the withdrawal amount.')
    return { grossLovelace, netLovelace: grossLovelace - built.fee }
  }

  async function isDevnetOpenPoolEligible(config: ProviderConfig, provider: VigilProvider, groupId: string, poolId: string) {
    const settings = await readSettings(provider, config)
    const { groups } = await fetchGroupMetrics(config, settings, true)
    const group = groups.find((g) => g.id === groupId)
    const id = canonicalPoolId(poolId)
    return group?.pools.some((p) => p.id === id && p.health === 'healthy') ?? false
  }

  async function checkDepositWallet(target: DepositTarget): Promise<void> {
    const active = activeWallet
    if (active?.id !== target.walletId) throw reviewExpiredError('Your wallet changed. Close this review.')
    const [id, address] = await Promise.all([active.wallet.getNetworkId(), active.wallet.getChangeAddress()])
    if (activeWallet !== active || address !== target.address ||
        id !== activeNetworkId() || target.network !== activeDeployment().network) {
      throw reviewExpiredError('Your wallet changed. Close this review.')
    }
  }

  async function buildForKind(kind: TxKind, opts: BuildTxOptions): Promise<MeshBuiltTx> {
    const { config, provider } = requireReady()
    const active = activeWallet
    if (!active) throw new Error('Connect a wallet first.')
    const wallet = active.wallet
    const dep = activeDeployment()
    const netInput = await resolveNetworkInput(provider, config)

    if (kind === 'open') {
      if (!opts.groupId || !opts.poolId) {
        throw new Error('Group and pool are required to open an account.')
      }
      if (config.kind === 'yaci' && !(await isDevnetOpenPoolEligible(config, provider, opts.groupId, opts.poolId))) {
        throw new Error('This pool is no longer eligible. Close this review and choose a group again.')
      }
      const address = await wallet.getChangeAddress()
      const { pubKeyHash } = deserializeAddress(address)
      if (!pubKeyHash) throw new Error('Wallet address has no payment key hash.')
      const ref = settingsRefFor(dep, activeNetworkId())
      const acc = new VigilAccount({
        params: {
          ownerKeyHash: pubKeyHash,
          settingsPolicy: ref.policyId,
          settingsTokenName: ref.tokenName,
          group: opts.groupId,
          feeBps: dep.feeBps,
          treasury: dep.treasury,
        },
        provider,
        network: netInput,
        wallet,
      })
      return acc.open(opts.poolId, wallet)
    }

    const target = kind === 'deposit' ? opts.depositTarget : undefined
    if (target) {
      await checkDepositWallet(target)
      if (activeWallet !== active) throw reviewExpiredError('Your wallet changed. Close this review.')
    }
    const session = target ?? lastSession ?? (await readWalletSession(active.id, active.name, wallet))
    const matched =
      matchedFor(session) ?? (await findUserAccount(provider, config, await readSettings(provider, config), session))
    if (!matched) throw new Error('No Vigil account found for this wallet.')
    if (target && (matched.closed || matched.account.baseAddress !== target.accountAddress)) {
      throw new Error('Could not verify the deposit account. Close this review and try again.')
    }
    const acc = new VigilAccount({
      params: matched.params,
      provider,
      network: netInput,
      wallet,
    })

    if (kind === 'deposit') {
      if (typeof opts.lovelace !== 'bigint') throw new Error('Deposit amount is required.')
      return acc.deposit(opts.lovelace, wallet)
    }
    if (kind === 'withdraw') return acc.withdraw(wallet)
    if (kind === 'reclaim') {
      const amount = opts.lovelace === 'all' ? undefined : opts.lovelace
      return acc.reclaim(amount, wallet)
    }
    return acc.close(wallet)
  }

  function parseHex64(returned: unknown): string | null {
    if (typeof returned !== 'string') return null
    const norm = returned.trim().replace(/^"|"$/g, '').toLowerCase()
    return /^[0-9a-f]{64}$/.test(norm) ? norm : null
  }

  async function checkTxSeenOnChain(provider: VigilProvider, txHash: string): Promise<boolean> {
    try {
      const utxos = await withDeadline(
        provider.fetchUTxOs(txHash),
        Math.min(submitTimeoutMs, 10_000),
        'Checking transaction',
      )
      return utxos.length > 0
    } catch {
      return false
    }
  }

  async function signAndSubmit(kind: TxKind, built: MeshBuiltTx, lovelace?: bigint): Promise<TxResult> {
    try {
      await built.sign()
    } catch (err) {
      if (isWalletDecline(err)) {
        const e = new Error('The user declined to sign.')
        e.name = TX_REJECTED
        throw e
      }
      throw new Error(safeErrorMessage(err))
    }

    const signedTx = built.signedTx
    if (!signedTx) {
      throw new Error('Signed transaction bytes are missing.')
    }
    const txHash = cst.Transaction.fromCbor(cst.HexBlob(signedTx)).getId().toLowerCase()
    const { config, provider } = requireReady()
    const wallet = activeWallet?.wallet

    const mapSubmitRejection = (err: unknown): Error => {
      if ((kind === 'withdraw' || kind === 'close') && isEpochRewardSubmitError(err)) {
        clearAccountCache()
        const e = new Error(EPOCH_REWARD_CHANGED_MESSAGE)
        e.name = EPOCH_REWARD_CHANGED
        return e
      }
      if (isInputsSpentError(err)) {
        clearAccountCache()
        return new Error(FUNDS_CHANGED_MESSAGE)
      }
      const dep = activeDeployment()
      const mapped = formatBrowserProviderError(err, config, dep.network)
      if (mapped.message === PROVIDER_TROUBLE_MESSAGE || mapped.message.startsWith('Could not reach ')) {
        return mapped
      }
      const detail = extractErrorDetail(err)
      const mappedDetail = formatBrowserProviderError(detail, config, dep.network)
      if (mappedDetail.message !== detail) return mappedDetail
      return new Error(`Transaction rejected: ${detail}`)
    }

    const recordPending = (uncertain: boolean): void => {
      spentByTx.set(
        txHash,
        new Set(built.inputs.map((i) => `${i.txHash}#${i.outputIndex}`)),
      )
      if (uncertain) uncertainTxs.add(txHash)
      if (kind === 'open' || kind === 'close') lastMatched = null
      const pending: PendingTx = { kind, txHash, lovelace, ...(uncertain ? { uncertain: true } : {}) }
      storage?.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({
          kind: pending.kind,
          txHash: pending.txHash,
          lovelace: kind !== 'reclaim' ? lovelace?.toString() : undefined,
          reclaimNetLovelace: kind === 'reclaim' ? lovelace?.toString() : undefined,
          uncertain: pending.uncertain,
        }),
      )
    }

    const finishUnknown = async (message: string): Promise<TxResult> => {
      if (await checkTxSeenOnChain(provider, txHash)) {
        recordPending(false)
        return { txHash }
      }
      recordPending(true)
      throw createSubmitUncertainError(txHash, message)
    }

    const handleInputsSpent = async (err: unknown): Promise<TxResult> => {
      // An inputs-spent / already-included answer after signing is never by itself proof that nothing
      // was sent: check once whether THIS signed transaction already landed on chain.
      if (confirmedTxs.has(txHash) || (await checkTxSeenOnChain(provider, txHash))) {
        markConfirmed(txHash)
        clearAccountCache()
        return { txHash }
      }
      // If this session already recorded the hash as uncertain, a missed lookup on a lagging
      // provider still cannot rule it out: keep tracking it as Unknown instead of rejecting.
      if (uncertainTxs.has(txHash)) {
        recordPending(true)
        throw createSubmitUncertainError(
          txHash,
          `The transaction may have been sent (hash ${txHash}). Checking the network for it before letting you try again.`,
        )
      }
      throw mapSubmitRejection(err)
    }

    // Once signed, there are strictly three outcomes:
    // 1. Submitted (a path returned the matching 64-char hex hash of the signed tx, or lookup finds it on chain).
    // 2. Rejected by the ledger (a recognisable ledger rejection; inputs-spent is rejected only after lookup says not found).
    // 3. Unknown (everything else: network errors, timeouts, 5xx, hash mismatches, non-64-hex returns,
    //    inputs-spent on the second path after a failed first path). Recorded as pending so the UI checks for it on chain.
    try {
      let walletTried = false
      let walletTimedOut = false

      if (wallet && typeof wallet.submitTx === 'function') {
        walletTried = true
        let walletReturned: unknown
        let walletThrew = false
        try {
          walletReturned = await withDeadline(wallet.submitTx(signedTx), submitTimeoutMs, 'Wallet submit')
        } catch (err) {
          walletThrew = true
          if (isTimeoutError(err)) walletTimedOut = true
          if (!walletTimedOut && isRecognisedLedgerRejection(err)) {
            if (isInputsSpentError(err)) {
              return await handleInputsSpent(err)
            }
            throw mapSubmitRejection(err)
          }
        }
        if (!walletThrew) {
          const got = parseHex64(walletReturned)
          if (got === txHash) {
            recordPending(false)
            return { txHash }
          }
          const msg =
            got !== null
              ? `The wallet returned hash ${got}, which does not match the signed transaction ${txHash}. Checking the network for ${txHash}.`
              : `The wallet did not return a verifiable transaction hash. Checking the network for ${txHash}.`
          return await finishUnknown(msg)
        }
      }

      let providerReturned: unknown
      let providerThrew = false
      let providerErr: unknown = null
      try {
        providerReturned = await withDeadline(provider.submitTx(signedTx), submitTimeoutMs, 'Provider submit')
      } catch (err) {
        providerThrew = true
        providerErr = err
      }
      if (!providerThrew) {
        const got = parseHex64(providerReturned)
        if (got === txHash) {
          recordPending(false)
          return { txHash }
        }
        const msg =
          got !== null
            ? `The provider returned hash ${got}, which does not match the signed transaction ${txHash}. Checking the network for ${txHash}.`
            : `The provider did not return a verifiable transaction hash. Checking the network for ${txHash}.`
        return await finishUnknown(msg)
      }
      const anyTimedOut = walletTimedOut || isTimeoutError(providerErr)
      const inputsSpentAfterWallet = walletTried && isInputsSpentError(providerErr)
      if (!anyTimedOut && !inputsSpentAfterWallet && isRecognisedLedgerRejection(providerErr)) {
        if (isInputsSpentError(providerErr)) {
          return await handleInputsSpent(providerErr)
        }
        throw mapSubmitRejection(providerErr)
      }
      const msg = `The transaction may have been sent (hash ${txHash}). Checking the network for it before letting you try again.`
      return await finishUnknown(msg)
    } finally {
      if (preparedTx?.built === built) preparedTx = null
    }
  }

  async function safeMetadataEntries(config: ProviderConfig): Promise<RawMetadataEntry[]> {
    try {
      return await cached('metadata', () =>
        fetchVigilMetadataEntries(getMetadataSource(config), { fetch: retryFetch }),
      )
    } catch {
      return []
    }
  }

  async function loadDevnetWalletModule() {
    if (!import.meta.env.DEV && !import.meta.env.VITE_INDEXER_URL) {
      throw new Error('Devnet wallet is only available on a local Yaci devnet.')
    }
    // Gated on DEV / VITE_INDEXER_URL + dynamic import so production preprod builds
    // never bundle devnetWallet or MeshWallet into AppShell.
    return import('./devnetWallet')
  }

  function buildSetupStatus(): SetupStatus {
    const config = currentProviderConfig()
    const dep = activeDeployment()
    const isDevnet = isLocalDevnetProvider(config)
    const producingTickers = devnetConfig
      ? devnetConfig.pools.filter((p) => p.producing).map((p) => p.ticker)
      : []
    return {
      network: dep.network,
      deployed: isDeploymentConfigured(dep),
      ...(isDeploymentConfigured(dep) ? { feeBps: dep.feeBps } : {}),
      hasProvider: config !== null,
      providerLabel: config ? providerLabel(config) : null,
      ...(isDevnet
        ? {
            isDevnet: true,
            epochLengthSec: activeEpochLengthSec(),
            cooldownEpochs: devnetConfig?.cooldownEpochs ?? DEVNET_COOLDOWN_EPOCHS,
            producingTickers,
            devnetServiceAvailable: devnetConfig !== null,
          }
        : {}),
    }
  }

  return {
    getSetupStatus(): SetupStatus {
      return buildSetupStatus()
    },

    async ensureReady(): Promise<SetupStatus> {
      const config = currentProviderConfig()
      await loadDevnetConfigIfNeeded(config)
      return buildSetupStatus()
    },

    async getEpochTiming(): Promise<EpochTiming | null> {
      const config = currentProviderConfig()
      if (!isLocalDevnetProvider(config)) return null
      await loadDevnetConfigIfNeeded(config)
      const { provider } = requireReady()
      return readEpochTiming(provider, config)
    },

    async setDevnetPoolState(poolId: string, state: SimPoolState): Promise<void> {
      const config = currentProviderConfig()
      if (!isLocalDevnetProvider(config)) {
        throw new Error('Pool simulation controls are only available on a local Yaci devnet.')
      }
      const svcUrl = resolveDevnetServiceUrl(config)
      if (!svcUrl) {
        throw new Error('Devnet pool simulator service is not configured.')
      }
      const res = await fetchImpl(`${svcUrl}/pools/${encodeURIComponent(poolId)}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Failed to update pool state (HTTP ${res.status}): ${text}`)
      }
      clearCache()
    },

    async topUpDevnetWallet(ada = 10_000): Promise<void> {
      const config = currentProviderConfig()
      if (!isLocalDevnetProvider(config) || !activeDevnetTopUp) {
        throw new Error('Devnet top-up is only available for the built-in Devnet wallet.')
      }
      await activeDevnetTopUp(ada)
      clearAccountCache()
    },

    async detectWallets() {
      const detected = await walletBridge.listWallets()
      const config = currentProviderConfig()
      if (isLocalDevnetProvider(config) && !deps.walletBridge) {
        return [{ id: DEVNET_WALLET_ID, name: DEVNET_WALLET_LABEL }, ...detected]
      }
      return detected
    },

    async connect(walletId) {
      const config = currentProviderConfig()
      if (walletId === DEVNET_WALLET_ID) {
        if (!isLocalDevnetProvider(config)) {
          throw new Error('Devnet wallet is only available on a local Yaci devnet.')
        }
        await loadDevnetConfigIfNeeded(config)
        const { provider } = requireReady()
        const mod = await loadDevnetWalletModule()
        const handle = await mod.createDevnetWallet({
          config,
          provider,
          storage,
          devnetServiceUrl: resolveDevnetServiceUrl(config),
          fetch: fetchImpl,
        })
        activeDevnetTopUp = handle.topUp
        activeWallet = { id: DEVNET_WALLET_ID, name: mod.DEVNET_WALLET_SHORT_NAME, wallet: handle.wallet }
        clearAccountCache()
        lastSession = null
        preparedTx = null
        storage?.setItem(WALLET_STORAGE_KEY, JSON.stringify({ id: DEVNET_WALLET_ID, name: mod.DEVNET_WALLET_SHORT_NAME }))
        return readWalletSession(DEVNET_WALLET_ID, mod.DEVNET_WALLET_SHORT_NAME, handle.wallet)
      }
      const wallets = await walletBridge.listWallets()
      const info = wallets.find((w) => w.id === walletId)
      let wallet: ConnectedWallet
      try {
        wallet = await walletBridge.enable(walletId)
      } catch (err) {
        if (isWalletDecline(err)) {
          const e = new Error('Connection declined in wallet.')
          e.name = TX_REJECTED
          throw e
        }
        throw new Error(safeErrorMessage(err))
      }
      const name = info?.name ?? walletId
      activeDevnetTopUp = null
      activeWallet = { id: walletId, name, wallet }
      clearAccountCache()
      lastSession = null
      preparedTx = null
      storage?.setItem(WALLET_STORAGE_KEY, JSON.stringify({ id: walletId, name }))
      return readWalletSession(walletId, name, wallet)
    },

    async getSession({ restore = true } = {}) {
      if (activeWallet) {
        return readWalletSession(activeWallet.id, activeWallet.name, activeWallet.wallet)
      }
      if (!restore) return null
      const raw = storage?.getItem(WALLET_STORAGE_KEY)
      if (!raw) return null
      try {
        const saved = JSON.parse(raw) as { id?: string; name?: string }
        if (!saved.id) return null
        if (saved.id === DEVNET_WALLET_ID) {
          const config = currentProviderConfig()
          if (!isLocalDevnetProvider(config)) return null
          await loadDevnetConfigIfNeeded(config)
          const { provider } = requireReady()
          const mod = await loadDevnetWalletModule()
          const handle = await mod.createDevnetWallet({
            config,
            provider,
            storage,
            devnetServiceUrl: resolveDevnetServiceUrl(config),
            fetch: fetchImpl,
          })
          activeDevnetTopUp = handle.topUp
          activeWallet = { id: DEVNET_WALLET_ID, name: mod.DEVNET_WALLET_SHORT_NAME, wallet: handle.wallet }
        } else {
          if (!(await walletBridge.isEnabled(saved.id))) return null
          const wallet = await walletBridge.enable(saved.id)
          activeDevnetTopUp = null
          activeWallet = { id: saved.id, name: saved.name ?? saved.id, wallet }
        }
      } catch {
        return null
      }
      // Once restored, propagate a balance error just like an active-handle read.
      // Retrying that read must not enable the wallet or run initial funding again.
      return readWalletSession(activeWallet.id, activeWallet.name, activeWallet.wallet)
    },

    async getPendingTx() {
      const raw = storage?.getItem(PENDING_STORAGE_KEY)
      if (!raw) return null
      try {
        const parsed = JSON.parse(raw) as {
          kind: TxKind; txHash: string; lovelace?: string; reclaimNetLovelace?: string; uncertain?: boolean
        }
        if (!parsed.kind || !parsed.txHash) return null
        // Once confirmed, never flip a transaction back to pending on a lagging provider read.
        if (confirmedTxs.has(parsed.txHash)) {
          storage?.removeItem(PENDING_STORAGE_KEY)
          return null
        }
        if (parsed.uncertain) uncertainTxs.add(parsed.txHash)
        // Older reclaim records stored the gross request. They have no net amount to restore.
        const lovelace = parsed.kind === 'reclaim' ? parsed.reclaimNetLovelace : parsed.lovelace
        return {
          kind: parsed.kind,
          txHash: parsed.txHash,
          lovelace: lovelace !== undefined ? BigInt(lovelace) : undefined,
          ...(parsed.uncertain ? { uncertain: true } : {}),
        }
      } catch {
        return null
      }
    },

    async disconnect() {
      activeWallet = null
      activeDevnetTopUp = null
      lastSession = null
      clearAccountCache()
      storage?.removeItem(WALLET_STORAGE_KEY)
      storage?.removeItem(PENDING_STORAGE_KEY)
    },

    invalidateCache() {
      clearCache()
    },

    async getGroups() {
      await loadDevnetConfigIfNeeded(currentProviderConfig())
      const { config, provider } = requireReady()
      const dep = activeDeployment()
      try {
        return await withDeadline(
          (async () => {
            const [settings] = await Promise.all([
              readSettings(provider, config),
              readLatestBlock(provider),
            ])
            const { groups } = await fetchGroupMetrics(config, settings)
            return groups
          })(),
          loadTimeoutMs,
          'Loading pools',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, dep.network)
      }
    },

    async getDelegation(session) {
      await loadDevnetConfigIfNeeded(currentProviderConfig())
      const { config, provider } = requireReady()
      const dep = activeDeployment()
      try {
        return await withDeadline(
          cached(`acct:delegation:${sessionKey(session)}`, async () => {
            const [block, epochTiming] = await Promise.all([
              readLatestBlock(provider),
              readEpochTiming(provider, config),
            ])
            const { stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(session.address)
            let pool: Pool | null = null

            const stakeHash = stakeCredentialHash || stakeScriptCredentialHash
            if (stakeHash) {
              const isScript = !stakeCredentialHash && Boolean(stakeScriptCredentialHash)
              const rewardAddr = serializeRewardAddress(stakeHash, isScript, activeNetworkId())
              const st = await fetchAccountStatus(provider, rewardAddr)
              if (st.poolId) {
                const norm = canonicalPoolId(st.poolId)
                const settings = await readSettings(provider, config).catch(() => null)
                const groupData = settings ? await fetchGroupMetrics(config, settings).catch(() => null) : null
                const fromGroup = groupData?.poolIndex.get(norm)
                if (fromGroup) {
                  pool = fromGroup
                } else {
                  const source = getPoolSource(config)
                  if (source) {
                    const [metrics] = await source.fetchPools([st.poolId])
                    pool = metrics ? mapPoolMetrics(metrics, dep.network) : null
                  } else {
                    throw new Error(DEVNET_POOL_METRICS_UNAVAILABLE)
                  }
                }
              }
            }

            return {
              pool,
              currentEpoch: block.epoch,
              checkedAt: new Date(now()).toISOString(),
              ...(epochTiming ? { epochTiming } : {}),
            }
          }),
          loadTimeoutMs,
          'Loading delegation',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, dep.network)
      }
    },

    async getAccount(session) {
      await loadDevnetConfigIfNeeded(currentProviderConfig())
      const { config, provider } = requireReady()
      const dep = activeDeployment()
      try {
        return await withDeadline(
          cached(`acct:account:${sessionKey(session)}`, async () => {
            const startAcctGen = genFor('acct:')
            const [settings, block] = await Promise.all([
              readSettings(provider, config),
              readLatestBlock(provider),
            ])
            const matched = await findUserAccount(provider, config, settings, session)
            if (genFor('acct:') === startAcctGen && (!lastSession || sessionKey(lastSession) === sessionKey(session))) {
              lastMatched = matched ? { owner: sessionKey(session), match: matched } : null
            }
            if (!matched) return null

            const [{ groups, metricsByGroup, poolIndex }, protoParams, metaEntries] = await Promise.all([
              fetchGroupMetrics(config, settings),
              readProtoParams(provider, block.epoch),
              safeMetadataEntries(config),
            ])

            const group = groups.find((g) => g.id === matched.groupId) ?? groups[0]!
            const groupMetrics = metricsByGroup.get(matched.groupId) ?? []
            const currentPoolId = matched.status.poolId ? canonicalPoolId(matched.status.poolId) : null

            // Never invent metrics or substitute another pool when the account's pool is not in its group.
            const rawOutside = outsideGroupPool(currentPoolId)
            const outsideMeta = currentPoolId ? devnetPoolMeta.get(currentPoolId) : undefined
            const pool: Pool =
              (currentPoolId ? group.pools.find((p) => p.id === currentPoolId) : undefined) ??
              (outsideMeta ? { ...rawOutside, ticker: outsideMeta.ticker, name: outsideMeta.name } : rawOutside)

            const minFeeLovelace = minCoin(
              output({
                address: dep.treasury,
                value: { lovelace: 1n },
                datum: {
                  type: 'inline',
                  data: credentialToData({ kind: 'script', hash: matched.account.scriptHash }),
                },
              }),
              protoParams,
            )

            const lastMoves = extractLastMoveEpochs(metaEntries, block.epoch)
            const activeThresholds = isLocalDevnetProvider(config)
              ? { ...DEFAULT_OPTIMIZER_THRESHOLDS, cooldownEpochs: devnetConfig?.cooldownEpochs ?? DEVNET_COOLDOWN_EPOCHS }
              : DEFAULT_OPTIMIZER_THRESHOLDS
            const decision = decideRebalance(
              groupMetrics,
              currentPoolId,
              activeThresholds,
              { currentEpoch: block.epoch, lastMoveEpoch: lastMoves.get(matched.account.scriptHash) ?? null },
            )
            const tickerFor = (poolId: string) =>
              poolIndex.get(poolId)?.ticker ?? devnetPoolMeta.get(poolId)?.ticker ?? shortPoolId(poolId)
            const advice: Advice =
              decision.action === 'stay'
                ? { action: 'stay', epoch: block.epoch, reason: formatDecision(decision) }
                : {
                    action: 'move',
                    to: poolIndex.get(decision.poolId) ?? pool,
                    epoch: block.epoch,
                    reason: formatDecision({
                      ...decision,
                      poolId: tickerFor(canonicalPoolId(decision.poolId)),
                    }),
                  }

            const rewardHistory = await cached(`acct:rewards:${matched.account.rewardAddress}`, () =>
              fetchRewardHistory(
                config,
                dep.network,
                matched.account.rewardAddress,
                tickerFor,
                retryFetch,
              ),
            )

            return {
              status: matched.closed ? 'closed' : 'open',
              address: matched.account.baseAddress,
              group,
              pool,
              lovelace: matched.baseLovelace,
              stakedLovelace: matched.baseLovelace + matched.status.withdrawableRewards,
              rewardsLovelace: matched.status.withdrawableRewards,
              feeBps: matched.params.feeBps,
              minFeeLovelace,
              depositLovelace: BigInt(protoParams.keyDeposit ?? '2000000'),
              operatorPaused: settings.paused,
              advice,
              currentEpoch: block.epoch,
              epochLengthSec: activeEpochLengthSec(),
              rewardHistory,
            }
          }),
          loadTimeoutMs,
          'Loading account',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, dep.network)
      }
    },

    async getActivity(session) {
      await loadDevnetConfigIfNeeded(currentProviderConfig())
      const { config, provider } = requireReady()
      const dep = activeDeployment()
      try {
        return await withDeadline(
          cached(`acct:activity:${sessionKey(session)}`, async () => {
            const [settings] = await Promise.all([
              readSettings(provider, config),
              readLatestBlock(provider),
            ])
            const matched = matchedFor(session) ?? (await findUserAccount(provider, config, settings, session))
            if (!matched) return []

            const [{ poolIndex }, entries] = await Promise.all([
              fetchGroupMetrics(config, settings),
              safeMetadataEntries(config),
            ])
            const tickerFor = (poolId: string) => {
              try {
                const norm = canonicalPoolId(poolId)
                return poolIndex.get(norm)?.ticker ?? devnetPoolMeta.get(norm)?.ticker ?? shortPoolId(norm)
              } catch {
                return shortPoolId(poolId)
              }
            }

            const items: ActivityItem[] = []
            for (const raw of entries) {
              try {
                const parsed = decodeVigilMetadata(raw.metadata)
                if (parsed.type !== 'rebalance') continue
                if (parsed.accountHash !== matched.account.scriptHash) continue
                const fromPoolId = parsed.fromPool ? canonicalPoolId(parsed.fromPool) : undefined
                const toPoolId = canonicalPoolId(parsed.toPool)
                items.push({
                  txHash: raw.txHash,
                  epoch: parsed.epoch ?? 0,
                  from: fromPoolId ? tickerFor(fromPoolId) : 'None',
                  to: tickerFor(toPoolId),
                  fromPoolId,
                  toPoolId,
                  reason: formatDecision({
                    action: 'move',
                    poolId: tickerFor(toPoolId),
                    reason: parsed.reason,
                  }),
                })
              } catch {
                continue
              }
            }
            return items.sort((a, b) => b.epoch - a.epoch)
          }),
          loadTimeoutMs,
          'Loading activity',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, dep.network)
      }
    },

    async buildTx(kind, options): Promise<BuiltTx> {
      await loadDevnetConfigIfNeeded(currentProviderConfig())
      const { config } = requireReady()
      const dep = activeDeployment()
      const opts = normalizeBuildOptions(options)
      const key = preparedKey(kind, opts)
      const seq = ++buildSeq
      const gen = genFor('acct:')
      preparedTx = null
      try {
        const built = await withDeadline(buildForKind(kind, opts), loadTimeoutMs, 'Building transaction')
        const reclaim = kind === 'reclaim' ? reclaimAmounts(built, opts.lovelace) : undefined
        if (seq === buildSeq) {
          preparedTx = { key, built, gen, devnetOpen: kind === 'open' && config.kind === 'yaci' }
        }
        const feeOut = built.outputs.find((o) => o.label === 'treasuryFee')
        const withdrawnLovelace =
          kind === 'withdraw' || kind === 'close'
            ? built.parts.reduce(
                (sum, p) => (p.kind === 'withdrawal' && p.amount !== undefined ? sum + BigInt(p.amount) : sum),
                0n,
              )
            : undefined
        return {
          networkFeeLovelace: built.fee,
          vigilFeeLovelace: feeOut ? feeOut.value.lovelace : 0n,
          withdrawnLovelace,
          ...(reclaim ? { reclaimAmounts: reclaim } : {}),
        }
      } catch (err) {
        throw formatBrowserProviderError(err, config, dep.network, 'build')
      }
    },

    async open(groupId, poolId) {
      const opts = { groupId, poolId }
      const review = requirePrepared('open', opts)
      if (review.devnetOpen) {
        const { config, provider } = requireReady()
        if (config.kind !== 'yaci' || requirePrepared('open', opts) !== review) throw reviewExpiredError()
        const eligible = await withDeadline(
          isDevnetOpenPoolEligible(config, provider, groupId, poolId),
          loadTimeoutMs,
          'Checking pool eligibility',
        ).catch(() => null)
        if (!eligible) {
          if (preparedTx === review) preparedTx = null
          const error = new Error(
            eligible === false
              ? 'The reviewed pool is no longer eligible. Nothing was sent. Close this review and choose a group again.'
              : 'Vigil could not verify the reviewed pool is still eligible. Nothing was sent. Close this review and try again.',
          )
          error.name = DEVNET_OPEN_REVIEW_EXPIRED
          throw error
        }
        // A provider change, cache invalidation, or newer review may have happened during the lookup.
        requireReady()
        if (requirePrepared('open', opts) !== review) throw reviewExpiredError()
      }
      const res = await signAndSubmit('open', review.built)
      lastMatched = null
      return res
    },

    async deposit(lovelace, depositTarget) {
      const opts = { lovelace, depositTarget }
      const review = requirePrepared('deposit', opts)
      if (depositTarget) {
        await withDeadline(checkDepositWallet(depositTarget), loadTimeoutMs, 'Checking wallet').catch((error) => {
          if (error instanceof Error && error.name === REVIEW_EXPIRED) throw error
          throw reviewExpiredError('Could not verify your wallet. Close this review and try again.')
        })
        requireReady()
        if (requirePrepared('deposit', opts) !== review) throw reviewExpiredError()
      }
      return signAndSubmit('deposit', review.built, lovelace)
    },

    async withdraw() {
      const { built } = requirePrepared('withdraw', {})
      const withdrawn = built.parts.reduce(
        (sum, p) => (p.kind === 'withdrawal' && p.amount !== undefined ? sum + BigInt(p.amount) : sum),
        0n,
      )
      const feeOut = built.outputs.find((o) => o.label === 'treasuryFee')
      const feePaid = feeOut ? feeOut.value.lovelace : 0n
      const net = withdrawn > feePaid + built.fee ? withdrawn - feePaid - built.fee : 0n
      return signAndSubmit('withdraw', built, net)
    },

    async reclaim(lovelace, reviewed) {
      const opts = { lovelace }
      const prepared = requirePrepared('reclaim', opts)
      const { built } = prepared
      const amounts = reclaimAmounts(built, lovelace)
      const rejectChangedBalance = () => {
        if (preparedTx === prepared) preparedTx = null
        throw reviewExpiredError(RECLAIM_BALANCE_CHANGED_MESSAGE)
      }
      if (reviewed && (amounts.grossLovelace !== reviewed.grossLovelace || amounts.netLovelace !== reviewed.netLovelace)) {
        rejectChangedBalance()
      }
      if (lovelace === 'all') {
        const { provider } = requireReady()
        const inputs = maxReclaimInputs(built)
        const address = inputs[0]?.address
        if (!address) throw reviewExpiredError()
        const current = await withDeadline(provider.fetchAddressUTxOs(address), loadTimeoutMs, 'Checking account balance')
        if (requirePrepared('reclaim', opts) !== prepared) throw reviewExpiredError()
        const currentIds = new Set(current.map((u) => `${u.input.txHash}#${u.input.outputIndex}`))
        const currentGross = current.reduce((sum, u) =>
          sum + BigInt(u.output.amount.find((asset) => asset.unit === 'lovelace')?.quantity ?? '0'), 0n)
        if (currentGross !== amounts.grossLovelace || currentIds.size !== inputs.length ||
          inputs.some((i) => !currentIds.has(`${i.txHash}#${i.outputIndex}`))) rejectChangedBalance()
      }
      return signAndSubmit('reclaim', built, amounts.netLovelace)
    },

    async close() {
      const { built } = requirePrepared('close', {})
      const res = await signAndSubmit('close', built)
      lastMatched = null
      return res
    },

    async awaitConfirmation(txHash) {
      if (confirmedTxs.has(txHash)) return
      const { provider } = requireReady()
      const walletAddr = activeWallet ? await activeWallet.wallet.getChangeAddress().catch(() => undefined) : undefined
      const spent = spentByTx.get(txHash)
      const deadline = now() + confirmTimeoutMs

      while (now() < deadline) {
        try {
          const txUtxos = await provider.fetchUTxOs(txHash)
          if (txUtxos.length > 0) {
            if (!walletAddr) {
              markConfirmed(txHash)
              clearAccountCache()
              return
            }
            const addrUtxos = await provider.fetchAddressUTxOs(walletAddr)
            const expectsWalletOutput = txUtxos.some((u) => !u.output.address || u.output.address === walletAddr)
            const hasNewOutput = !expectsWalletOutput || addrUtxos.some((u) => u.input.txHash === txHash)
            const spentCleared =
              !spent || !addrUtxos.some((u) => spent.has(`${u.input.txHash}#${u.input.outputIndex}`))
            if (hasNewOutput && spentCleared) {
              markConfirmed(txHash)
              clearAccountCache()
              return
            }
          }
        } catch {
          // 404 while tx is not indexed yet; keep polling.
        }
        await new Promise<void>((r) => setTimeout(r, confirmIntervalMs))
      }
      const stored = storage?.getItem(PENDING_STORAGE_KEY)
      if (stored) {
        try {
          const parsed = JSON.parse(stored) as { txHash?: string }
          if (parsed.txHash === txHash) storage?.removeItem(PENDING_STORAGE_KEY)
        } catch {
          // ignore malformed storage
        }
      }
      throw new Error(`Timed out waiting for transaction ${txHash} to confirm.`)
    },

    async isTxConfirmed(txHash) {
      if (confirmedTxs.has(txHash)) return true
      const { provider } = requireReady()
      const seen = await checkTxSeenOnChain(provider, txHash)
      if (seen) {
        markConfirmed(txHash)
        clearAccountCache()
      }
      return seen
    },
  }
}

export const liveApi: VigilApi = createLiveApi()

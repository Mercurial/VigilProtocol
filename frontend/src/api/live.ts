// Live implementation of VigilApi backed by `vigil-off-chain` and MeshJS `BrowserWallet`.
// Imports only the browser-safe root entry of `vigil-off-chain` (never `vigil-off-chain/node`).
import {
  BrowserWallet,
  type BuiltTx as MeshBuiltTx,
  cst,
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
  epochsPerYearForNetwork,
  extractLastMoveEpochs,
  fetchAccountStatus,
  fetchLatestBlock,
  fetchVigilMetadataEntries,
  findSettingsUtxo,
  formatDecision,
  formatIneligibility,
  hasBundledBlueprint,
  type MetadataLabelSource,
  type PoolMetrics,
  type PoolSource,
  type RawMetadataEntry,
  scorePool,
  settingsRefFor,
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
  EPOCH_REWARD_CHANGED_MESSAGE,
  extractErrorDetail,
  formatBrowserProviderError,
  FUNDS_CHANGED_MESSAGE,
  isEpochRewardSubmitError,
  isInputsSpentError,
  isRecognisedLedgerRejection,
  isTimeoutError,
  koiosBaseUrl,
  PROVIDER_TROUBLE_MESSAGE,
  type ProviderConfig,
  providerLabel,
  RATE_LIMIT_MESSAGE,
  type RateLimitRetryOptions,
  resolveProvider,
  REVIEW_EXPIRED_MESSAGE,
  safeErrorMessage,
  type StorageLike,
} from './provider'
import {
  type ActivityItem,
  type Advice,
  type BuiltTx,
  type BuildTxOptions,
  createSubmitUncertainError,
  EPOCH_REWARD_CHANGED,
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
    annualisedReturn: scorePool(metrics),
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

export function rankPools(metricsList: readonly PoolMetrics[], network: Network): Pool[] {
  const thresholds = DEFAULT_OPTIMIZER_THRESHOLDS
  const scored = metricsList.map((m) => ({
    metrics: m,
    eligible: checkPoolEligibility(m, thresholds) === null,
    score: scorePool(m),
  }))
  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1
    const sa = Number.isFinite(a.score) ? a.score : -Infinity
    const sb = Number.isFinite(b.score) ? b.score : -Infinity
    return sb - sa
  })
  return scored.map((s) => mapPoolMetrics(s.metrics, network))
}

function syntheticDevnetMetrics(poolId: string, currentEpoch: number): PoolMetrics {
  const bech32 = canonicalPoolId(poolId)
  return {
    id: bech32,
    ticker: shortPoolId(bech32),
    name: `Devnet pool ${shortPoolId(bech32)}`,
    retired: false,
    retiringEpoch: null,
    saturation: 0.25,
    margin: 0.01,
    fixedCost: 340_000_000n,
    pledge: 100_000_000n,
    pledgeMet: true,
    recent: Array.from({ length: 5 }, (_, i) => ({
      epoch: Math.max(0, currentEpoch - 1 - i),
      blocks: 10,
      delegatorReturn: 0.03,
    })),
  }
}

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
  const deployment = deps.deployment ?? defaultDeployment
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
  const networkId = networkIdFor(deployment.network)
  const networkInput: NetworkInput = deps.networkInput ?? deployment.network

  let activeWallet: { id: string; name: string; wallet: ConnectedWallet } | null = null
  let cachedProviderKey: string | null = null
  let cachedProvider: VigilProvider | null = null
  let lastMatched: MatchedAccount | null = null
  let lastSession: WalletSession | null = null
  let preparedTx: { key: string; built: MeshBuiltTx; gen: number } | null = null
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
    if (!isDeploymentConfigured(deployment)) {
      throw new Error(`Vigil is not deployed on ${deployment.network} yet.`)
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
    const provider = deps.createProvider
      ? deps.createProvider(config, deployment.network)
      : createChainProvider(config, deployment.network, undefined, deps.rateLimitRetry)
    cachedProvider = provider
    cachedProviderKey = key
    return { config, provider }
  }

  function getPoolSource(config: ProviderConfig): PoolSource | null {
    return deps.createPoolSource
      ? deps.createPoolSource(config, deployment.network)
      : createBrowserPoolSource(config, deployment.network, fetchImpl, undefined, deps.rateLimitRetry)
  }

  function getMetadataSource(config: ProviderConfig): MetadataLabelSource {
    return deps.createMetadataSource
      ? deps.createMetadataSource(config, deployment.network)
      : createBrowserMetadataSource(config, deployment.network)
  }

  async function readSettings(provider: VigilProvider, config: ProviderConfig): Promise<VigilConfig> {
    return cached('settings', async () => {
      const ref = settingsRefFor(deployment, networkId)
      try {
        const utxo = await findSettingsUtxo(provider, ref)
        if (!utxo?.output.plutusData) {
          throw new Error(`Vigil Settings UTxO not found on ${deployment.network}.`)
        }
        return decodeSettings(utxo.output.plutusData).state.config
      } catch (err) {
        throw formatBrowserProviderError(err, config, deployment.network)
      }
    })
  }

  async function readLatestBlock(provider: VigilProvider) {
    return cached('latestBlock', () => fetchLatestBlock(provider))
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
    currentEpoch: number,
  ): Promise<{ groups: PoolGroup[]; metricsByGroup: Map<string, PoolMetrics[]>; poolIndex: Map<string, Pool> }> {
    const key = `groupMetrics:${JSON.stringify(settings.groups)}`
    return cached(key, async () => {
      const source = getPoolSource(config)
      const metricsByGroup = new Map<string, PoolMetrics[]>()
      const poolIndex = new Map<string, Pool>()
      const groups: PoolGroup[] = []

      const entries = Object.entries(settings.groups)
      const uniqueIds = [...new Set(entries.flatMap(([, ids]) => ids.map((id) => canonicalPoolId(id))))]
      const byId = new Map<string, PoolMetrics>()
      if (uniqueIds.length > 0) {
        let fetched: PoolMetrics[]
        if (source) {
          try {
            fetched = await source.fetchPools(uniqueIds)
          } catch (err) {
            throw formatBrowserProviderError(err, config, deployment.network)
          }
        } else {
          fetched = uniqueIds.map((id) => syntheticDevnetMetrics(id, currentEpoch))
        }
        for (const m of fetched) byId.set(canonicalPoolId(m.id), m)
      }

      for (const [groupId, poolIds] of entries) {
        const metrics = poolIds
          .map((id) => byId.get(canonicalPoolId(id)))
          .filter((m): m is PoolMetrics => m !== undefined)
        metricsByGroup.set(groupId, metrics)
        const ranked = rankPools(metrics, deployment.network)
        for (const p of ranked) poolIndex.set(p.id, p)
        groups.push({
          id: groupId,
          name: formatGroupName(groupId),
          rule: 'Curated pools watched by Vigil, ranked by recent delegator return.',
          pools: ranked,
        })
      }

      return { groups, metricsByGroup, poolIndex }
    })
  }

  async function findUserAccount(
    provider: VigilProvider,
    settings: VigilConfig,
    session: WalletSession,
  ): Promise<MatchedAccount | null> {
    return cached(`acct:match:${session.address}`, async () => {
      const { pubKeyHash } = deserializeAddress(session.address)
      if (!pubKeyHash) return null
      const settingsRef = settingsRefFor(deployment, networkId)
      let closedCandidate: MatchedAccount | null = null

      for (const groupId of Object.keys(settings.groups)) {
        const params: AccountParams = {
          ownerKeyHash: pubKeyHash,
          settingsPolicy: settingsRef.policyId,
          settingsTokenName: settingsRef.tokenName,
          group: groupId,
          feeBps: deployment.feeBps,
          treasury: deployment.treasury,
        }
        const account = new VigilAccount({
          params,
          provider,
          network: networkInput,
          wallet: activeWallet?.wallet,
        })
        const [status, utxos] = await Promise.all([
          account.status(),
          provider.fetchAddressUTxOs(account.baseAddress).catch(() => []),
        ])
        const baseLovelace = utxos.reduce((sum, u) => {
          const coin = u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0'
          return sum + BigInt(coin)
        }, 0n)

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

  function buildSessionFromWallet(
    id: string,
    name: string,
    walletNetId: number,
    address: string,
    lovelace: bigint,
  ): WalletSession {
    const expectedNetId = networkId
    const network: Network =
      walletNetId === expectedNetId
        ? deployment.network
        : walletNetId === 1
          ? 'mainnet'
          : 'preprod'
    return { walletId: id, walletName: name, network, address, lovelace }
  }

  async function readWalletSession(id: string, name: string, wallet: ConnectedWallet): Promise<WalletSession> {
    const [walletNetId, address, lovelaceStr] = await Promise.all([
      wallet.getNetworkId(),
      wallet.getChangeAddress(),
      wallet.getLovelace(),
    ])
    const s = buildSessionFromWallet(id, name, walletNetId, address, BigInt(lovelaceStr))
    lastSession = s
    return s
  }

  function normalizeBuildOptions(options?: bigint | BuildTxOptions): BuildTxOptions {
    if (typeof options === 'bigint') return { lovelace: options }
    return options ?? {}
  }

  function preparedKey(kind: TxKind, opts: BuildTxOptions): string {
    if (kind === 'open') return `open:${opts.groupId ?? ''}:${opts.poolId ?? ''}`
    if (kind === 'deposit') return `deposit:${opts.lovelace?.toString() ?? ''}`
    if (kind === 'reclaim') return `reclaim:${opts.lovelace === 'all' ? 'all' : (opts.lovelace?.toString() ?? '')}`
    return kind
  }

  function requirePrepared(kind: TxKind, opts: BuildTxOptions): MeshBuiltTx {
    const key = preparedKey(kind, opts)
    if (preparedTx && preparedTx.key === key && preparedTx.gen === genFor('acct:')) {
      return preparedTx.built
    }
    const e = new Error(REVIEW_EXPIRED_MESSAGE)
    e.name = REVIEW_EXPIRED
    throw e
  }

  async function buildForKind(kind: TxKind, opts: BuildTxOptions): Promise<MeshBuiltTx> {
    const { config, provider } = requireReady()
    if (!activeWallet) throw new Error('Connect a wallet first.')
    const wallet = activeWallet.wallet

    try {
      if (kind === 'open') {
        if (!opts.groupId || !opts.poolId) {
          throw new Error('Group and pool are required to open an account.')
        }
        const address = await wallet.getChangeAddress()
        const { pubKeyHash } = deserializeAddress(address)
        if (!pubKeyHash) throw new Error('Wallet address has no payment key hash.')
        const ref = settingsRefFor(deployment, networkId)
        const acc = new VigilAccount({
          params: {
            ownerKeyHash: pubKeyHash,
            settingsPolicy: ref.policyId,
            settingsTokenName: ref.tokenName,
            group: opts.groupId,
            feeBps: deployment.feeBps,
            treasury: deployment.treasury,
          },
          provider,
          network: networkInput,
          wallet,
        })
        return await acc.open(opts.poolId, wallet)
      }

      const session = lastSession ?? (await readWalletSession(activeWallet.id, activeWallet.name, wallet))
      const matched =
        lastMatched ?? (await findUserAccount(provider, await readSettings(provider, config), session))
      if (!matched) throw new Error('No Vigil account found for this wallet.')
      const acc = new VigilAccount({
        params: matched.params,
        provider,
        network: networkInput,
        wallet,
      })

      if (kind === 'deposit') {
        if (typeof opts.lovelace !== 'bigint') throw new Error('Deposit amount is required.')
        return await acc.deposit(opts.lovelace, wallet)
      }
      if (kind === 'withdraw') return await acc.withdraw(wallet)
      if (kind === 'reclaim') {
        const amount = opts.lovelace === 'all' ? undefined : opts.lovelace
        return await acc.reclaim(amount, wallet)
      }
      return await acc.close(wallet)
    } catch (err) {
      throw formatBrowserProviderError(err, config, deployment.network)
    }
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
      const mapped = formatBrowserProviderError(err, config, deployment.network)
      if (
        mapped.message === PROVIDER_TROUBLE_MESSAGE ||
        mapped.message === RATE_LIMIT_MESSAGE ||
        mapped.message.startsWith('Could not reach ') ||
        mapped.message.startsWith('Demeter did not accept ')
      ) {
        return mapped
      }
      const detail = extractErrorDetail(err)
      const mappedDetail = formatBrowserProviderError(detail, config, deployment.network)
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
          lovelace: pending.lovelace !== undefined ? pending.lovelace.toString() : undefined,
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

  return {
    getSetupStatus(): SetupStatus {
      const config = currentProviderConfig()
      return {
        network: deployment.network,
        deployed: isDeploymentConfigured(deployment),
        hasProvider: config !== null,
        providerLabel: config ? providerLabel(config) : null,
      }
    },

    async detectWallets() {
      return walletBridge.listWallets()
    },

    async connect(walletId) {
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
      activeWallet = { id: walletId, name, wallet }
      lastMatched = null
      preparedTx = null
      storage?.setItem(WALLET_STORAGE_KEY, JSON.stringify({ id: walletId, name }))
      return readWalletSession(walletId, name, wallet)
    },

    async getSession() {
      if (activeWallet) {
        return readWalletSession(activeWallet.id, activeWallet.name, activeWallet.wallet)
      }
      const raw = storage?.getItem(WALLET_STORAGE_KEY)
      if (!raw) return null
      try {
        const saved = JSON.parse(raw) as { id?: string; name?: string }
        if (!saved.id) return null
        if (!(await walletBridge.isEnabled(saved.id))) return null
        const wallet = await walletBridge.enable(saved.id)
        const name = saved.name ?? saved.id
        activeWallet = { id: saved.id, name, wallet }
        return readWalletSession(saved.id, name, wallet)
      } catch {
        return null
      }
    },

    async getPendingTx() {
      const raw = storage?.getItem(PENDING_STORAGE_KEY)
      if (!raw) return null
      try {
        const parsed = JSON.parse(raw) as { kind: TxKind; txHash: string; lovelace?: string; uncertain?: boolean }
        if (!parsed.kind || !parsed.txHash) return null
        // Once confirmed, never flip a transaction back to pending on a lagging provider read.
        if (confirmedTxs.has(parsed.txHash)) {
          storage?.removeItem(PENDING_STORAGE_KEY)
          return null
        }
        if (parsed.uncertain) uncertainTxs.add(parsed.txHash)
        return {
          kind: parsed.kind,
          txHash: parsed.txHash,
          lovelace: parsed.lovelace !== undefined ? BigInt(parsed.lovelace) : undefined,
          ...(parsed.uncertain ? { uncertain: true } : {}),
        }
      } catch {
        return null
      }
    },

    async disconnect() {
      activeWallet = null
      lastSession = null
      clearAccountCache()
      storage?.removeItem(WALLET_STORAGE_KEY)
      storage?.removeItem(PENDING_STORAGE_KEY)
    },

    invalidateCache() {
      clearCache()
    },

    async getGroups() {
      const { config, provider } = requireReady()
      try {
        return await withDeadline(
          (async () => {
            const [settings, block] = await Promise.all([
              readSettings(provider, config),
              readLatestBlock(provider),
            ])
            const { groups } = await fetchGroupMetrics(config, settings, block.epoch)
            return groups
          })(),
          loadTimeoutMs,
          'Loading pools',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, deployment.network)
      }
    },

    async getDelegation(session) {
      const { config, provider } = requireReady()
      try {
        return await withDeadline(
          cached(`acct:delegation:${session.address}`, async () => {
            const block = await readLatestBlock(provider)
            const { stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(session.address)
            let pool: Pool | null = null

            const stakeHash = stakeCredentialHash || stakeScriptCredentialHash
            if (stakeHash) {
              const isScript = !stakeCredentialHash && Boolean(stakeScriptCredentialHash)
              const rewardAddr = serializeRewardAddress(stakeHash, isScript, networkId)
              const st = await fetchAccountStatus(provider, rewardAddr)
              if (st.poolId) {
                const norm = canonicalPoolId(st.poolId)
                const settings = await readSettings(provider, config).catch(() => null)
                const groupData = settings ? await fetchGroupMetrics(config, settings, block.epoch).catch(() => null) : null
                const fromGroup = groupData?.poolIndex.get(norm)
                if (fromGroup) {
                  pool = fromGroup
                } else {
                  const source = getPoolSource(config)
                  if (source) {
                    const [metrics] = await source.fetchPools([st.poolId])
                    pool = metrics ? mapPoolMetrics(metrics, deployment.network) : null
                  } else {
                    pool = mapPoolMetrics(syntheticDevnetMetrics(st.poolId, block.epoch), deployment.network)
                  }
                }
              }
            }

            return {
              pool,
              currentEpoch: block.epoch,
              checkedAt: new Date(now()).toISOString(),
            }
          }),
          loadTimeoutMs,
          'Loading delegation',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, deployment.network)
      }
    },

    async getAccount(session) {
      const { config, provider } = requireReady()
      try {
        return await withDeadline(
          cached(`acct:account:${session.address}`, async () => {
            const startAcctGen = genFor('acct:')
            const [settings, block] = await Promise.all([
              readSettings(provider, config),
              readLatestBlock(provider),
            ])
            const matched = await findUserAccount(provider, settings, session)
            if (genFor('acct:') === startAcctGen) lastMatched = matched
            if (!matched) return null

            const [{ groups, metricsByGroup, poolIndex }, protoParams, metaEntries] = await Promise.all([
              fetchGroupMetrics(config, settings, block.epoch),
              readProtoParams(provider, block.epoch),
              safeMetadataEntries(config),
            ])

            const group = groups.find((g) => g.id === matched.groupId) ?? groups[0]!
            const groupMetrics = metricsByGroup.get(matched.groupId) ?? []
            const currentPoolId = matched.status.poolId ? canonicalPoolId(matched.status.poolId) : null

            // Never invent metrics or substitute another pool when the account's pool is not in its group.
            const pool: Pool =
              (currentPoolId ? group.pools.find((p) => p.id === currentPoolId) : undefined) ??
              outsideGroupPool(currentPoolId)

            const minFeeLovelace = minCoin(
              output({
                address: deployment.treasury,
                value: { lovelace: 1n },
                datum: {
                  type: 'inline',
                  data: credentialToData({ kind: 'script', hash: matched.account.scriptHash }),
                },
              }),
              protoParams,
            )

            const lastMoves = extractLastMoveEpochs(metaEntries, block.epoch)
            const decision = decideRebalance(
              groupMetrics,
              currentPoolId,
              DEFAULT_OPTIMIZER_THRESHOLDS,
              { currentEpoch: block.epoch, lastMoveEpoch: lastMoves.get(matched.account.scriptHash) ?? null },
            )
            const advice: Advice =
              decision.action === 'stay'
                ? { action: 'stay', epoch: block.epoch, reason: formatDecision(decision) }
                : {
                    action: 'move',
                    to: poolIndex.get(decision.poolId) ?? pool,
                    epoch: block.epoch,
                    reason: formatDecision(decision),
                  }

            const tickerFor = (poolId: string) => poolIndex.get(poolId)?.ticker ?? shortPoolId(poolId)
            const rewardHistory = await cached(`acct:rewards:${matched.account.rewardAddress}`, () =>
              fetchRewardHistory(
                config,
                deployment.network,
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
              rewardHistory,
            }
          }),
          loadTimeoutMs,
          'Loading account',
        )
      } catch (err) {
        throw formatBrowserProviderError(err, config, deployment.network)
      }
    },

    async getActivity(session) {
      const { config, provider } = requireReady()
      try {
        return await withDeadline(
          cached(`acct:activity:${session.address}`, async () => {
            const [settings, block] = await Promise.all([
              readSettings(provider, config),
              readLatestBlock(provider),
            ])
            const matched = lastMatched ?? (await findUserAccount(provider, settings, session))
            if (!matched) return []

            const [{ poolIndex }, entries] = await Promise.all([
              fetchGroupMetrics(config, settings, block.epoch),
              safeMetadataEntries(config),
            ])
            const tickerFor = (poolId: string) => {
              try {
                const norm = canonicalPoolId(poolId)
                return poolIndex.get(norm)?.ticker ?? shortPoolId(norm)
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
                items.push({
                  txHash: raw.txHash,
                  epoch: parsed.epoch ?? 0,
                  from: parsed.fromPool ? tickerFor(parsed.fromPool) : 'None',
                  to: tickerFor(parsed.toPool),
                  reason: formatDecision({
                    action: 'move',
                    poolId: tickerFor(parsed.toPool),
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
        throw formatBrowserProviderError(err, config, deployment.network)
      }
    },

    async buildTx(kind, options): Promise<BuiltTx> {
      const { config } = requireReady()
      const opts = normalizeBuildOptions(options)
      const key = preparedKey(kind, opts)
      const seq = ++buildSeq
      const gen = genFor('acct:')
      preparedTx = null
      try {
        const built = await withDeadline(buildForKind(kind, opts), loadTimeoutMs, 'Building transaction')
        if (seq === buildSeq) {
          preparedTx = { key, built, gen }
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
        }
      } catch (err) {
        throw formatBrowserProviderError(err, config, deployment.network)
      }
    },

    async open(groupId, poolId) {
      const built = requirePrepared('open', { groupId, poolId })
      const res = await signAndSubmit('open', built)
      lastMatched = null
      return res
    },

    async deposit(lovelace) {
      const built = requirePrepared('deposit', { lovelace })
      return signAndSubmit('deposit', built, lovelace)
    },

    async withdraw() {
      const built = requirePrepared('withdraw', {})
      const withdrawn = built.parts.reduce(
        (sum, p) => (p.kind === 'withdrawal' && p.amount !== undefined ? sum + BigInt(p.amount) : sum),
        0n,
      )
      const feeOut = built.outputs.find((o) => o.label === 'treasuryFee')
      const feePaid = feeOut ? feeOut.value.lovelace : 0n
      const net = withdrawn > feePaid + built.fee ? withdrawn - feePaid - built.fee : 0n
      return signAndSubmit('withdraw', built, net)
    },

    async reclaim(lovelace) {
      const built = requirePrepared('reclaim', { lovelace })
      const shown = lovelace === 'all' ? undefined : lovelace
      return signAndSubmit('reclaim', built, shown)
    },

    async close() {
      const built = requirePrepared('close', {})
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

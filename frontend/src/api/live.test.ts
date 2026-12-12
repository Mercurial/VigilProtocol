import {
  type AccountInfo,
  cst,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  deserializeAddress,
  MeshWallet,
  OfflineFetcher,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
  serializePoolId,
  type UTxO,
} from '@meshsdk/core'
import { SETTINGS_TOKEN_NAME, settingsDatumToData } from '@contracts-library/meshjs'
import { describe, expect, it } from 'vitest'
import {
  calculateFee,
  decodeVigilMetadata,
  demeterUrl,
  deriveAccount,
  encodeOpenMetadata,
  encodeRebalanceMetadata,
  feeOutputLovelace,
  formatDecision,
  hasBundledBlueprint,
  isValidDemeterApiKey,
  type PoolEpochMetrics,
  type PoolMetrics,
  type PoolSource,
  scorePool,
  type SerializedSimPool,
  settingsRefFor,
  type SimulatorPoolsResponse,
  VIGIL_METADATA_LABEL,
  type VigilConfig,
  type VigilProvider,
  vigilSettingsData,
} from 'vigil-off-chain'
import { defaultDeployment, isDeploymentConfigured, type VigilDeployment } from './deployment'
import { getLightNetworkInfo } from './devnetEnv'
import { formatIgnoredIndexerWarning, resolveViteDevnetConfig } from './devnetProxyConfig'
import { createDevnetWallet, DEVNET_WALLET_ID, DEVNET_WALLET_LABEL } from './devnetWallet'
import { type ConnectedWallet, createLiveApi, groupRuleText, mapPoolMetrics, rankPools, type WalletBridge } from './live'
import {
  clearStoredProvider,
  createBrowserMetadataSource,
  createBrowserPoolSource,
  createChainProvider,
  createRetryFetch,
  demeterAuthErrorMessage,
  DEVNET_UNREACHABLE_MESSAGE,
  EPOCH_REWARD_CHANGED_MESSAGE,
  extractErrorDetail,
  fetchVerifiedAccountUtxos,
  formatBrowserProviderError,
  FUNDS_CHANGED_MESSAGE,
  isLocalDevnetProvider,
  isLocalDevnetUrl,
  isRecognisedLedgerRejection,
  isTimeoutError,
  KOIOS_PUBLIC_URLS,
  koiosBaseUrl,
  loadEnvProvider,
  loadStoredProvider,
  parseRetryAfterMs,
  PROVIDER_TROUBLE_MESSAGE,
  providerLabel,
  RATE_LIMIT_BUILD_MESSAGE,
  RATE_LIMIT_MESSAGE,
  readAddressLovelace,
  RECLAIM_BALANCE_CHANGED_MESSAGE,
  redactSecrets,
  REVIEW_EXPIRED_MESSAGE,
  safeErrorMessage,
  saveStoredProvider,
  type StorageLike,
  validateDemeterKey,
} from './provider'
import {
  DEVNET_OPEN_REVIEW_EXPIRED,
  EPOCH_REWARD_CHANGED,
  isEpochRewardChanged,
  isReviewExpired,
  isSubmitUncertain,
  isTxRejected,
  REVIEW_EXPIRED,
  SUBMIT_UNCERTAIN,
  TX_REJECTED,
} from './types'
import {
  EXAMPLE_FEE_LOVELACE,
  EXAMPLE_REWARDS_LOVELACE,
  SMALL_EXAMPLE_FEE_LOVELACE,
  SMALL_EXAMPLE_REWARDS_LOVELACE,
} from '../lib/constants'
import { closeQuote, reclaimQuote, vigilFee, withdrawQuote } from '../lib/fees'
import { annualisedReturn, rateText } from '../lib/format'

const TREASURY = serializeAddressObj(pubKeyAddress('44'.repeat(28), '45'.repeat(28), false), 0)
const POOL_A_HASH = 'aa'.repeat(28)
const POOL_B_HASH = 'bb'.repeat(28)
const POOL_C_HASH = 'cc'.repeat(28)
const POOL_A = serializePoolId(POOL_A_HASH)
const POOL_B = serializePoolId(POOL_B_HASH)
const POOL_C = serializePoolId(POOL_C_HASH)

const DEPLOYMENT: VigilDeployment = {
  seedUtxo: { txHash: '11'.repeat(32), outputIndex: 0 },
  authKeyHash: '99'.repeat(28),
  applyDelay: 0,
  network: 'preprod',
  treasury: TREASURY,
  feeBps: 500,
}

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
  }
}

function recent(ret: number, blocks = 10): PoolEpochMetrics[] {
  return Array.from({ length: 5 }, (_, i) => ({
    epoch: 329 - i,
    blocks,
    delegatorReturn: ret,
  }))
}

function makePool(overrides: Partial<PoolMetrics> & { id: string }): PoolMetrics {
  return {
    ticker: overrides.id.slice(-4).toUpperCase(),
    name: `Pool ${overrides.id.slice(-4)}`,
    retired: false,
    retiringEpoch: null,
    saturation: 0.4,
    margin: 0.02,
    fixedCost: 170_000_000n,
    pledge: 100_000_000_000n,
    pledgeMet: true,
    recent: recent(0.03),
    ...overrides,
  }
}

function toIndexerJson(value: unknown): unknown {
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString('hex')}`
  if (typeof value === 'bigint') return Number(value)
  if (Array.isArray(value)) return value.map(toIndexerJson)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = toIndexerJson(v)
    return out
  }
  return value
}

function metadatumToIndexerJson(value: unknown): unknown {
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString('hex')}`
  if (typeof value === 'bigint') return Number(value)
  if (value instanceof Map) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of value.entries()) out[String(k)] = metadatumToIndexerJson(v)
    return out
  }
  if (Array.isArray(value)) return value.map(metadatumToIndexerJson)
  return value
}

async function setupFakeChain(options: {
  groups?: Record<string, string[]>
  paused?: boolean
  walletNetworkId?: number
  declineSign?: boolean
  submitError?: Error | (() => Error | null)
  walletSubmit?: (txHex: string) => Promise<string>
  providerSubmit?: (txHex: string) => Promise<string>
  omitWalletSubmit?: boolean
  submitTimeoutMs?: number
  confirmTimeoutMs?: number
  poolMetrics?: Record<string, PoolMetrics>
  metadataEntries?: Array<{ tx_hash: string; json_metadata: unknown }>
  onAccountGet?: (addr: string) => Promise<void>
  onWalletUtxos?: () => Promise<void>
}) {
  const fetcher = new OfflineFetcher('preprod')
  fetcher.addProtocolParameters(DEFAULT_PROTOCOL_PARAMETERS)

  const accountInfos = new Map<string, AccountInfo>()
  const submittedTxs: string[] = []
  const walletSubmitCalls: string[] = []
  const providerSubmitCalls: string[] = []
  let accountStatusReads = 0
  let signCalls = 0

  const provider: VigilProvider = Object.assign(fetcher, {
    fetchCostModels: async () => [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
    fetchLatestBlock: async () => ({
      time: 1700000000,
      height: 100,
      hash: '00'.repeat(32),
      slot: '1000',
      epoch: 330,
      epochSlot: '100',
      slotLeader: '',
      size: 0,
      txCount: 0,
      output: '0',
      fees: '0',
      previousBlock: '',
      nextBlock: '',
      confirmations: 0,
      operationalCertificate: '',
      VRFKey: '',
    }),
    get: async (path: string) => {
      if (path.startsWith('accounts/')) {
        accountStatusReads++
        const addr = path.slice('accounts/'.length)
        const info = accountInfos.get(addr)
        if (options.onAccountGet) await options.onAccountGet(addr)
        if (!info) throw JSON.stringify({ status: 404, data: { message: 'Not Found' } })
        return {
          active: info.active,
          pool_id: info.poolId || null,
          controlled_amount: info.balance,
          withdrawable_amount: info.rewards,
        }
      }
      throw new Error(`Unexpected provider.get(${path})`)
    },
    fetchAccountInfo: async (addr: string): Promise<AccountInfo> => {
      accountStatusReads++
      const info = accountInfos.get(addr)
      if (options.onAccountGet) await options.onAccountGet(addr)
      if (!info) throw JSON.stringify({ status: 404, data: { message: 'Not Found' } })
      return info
    },
    submitTx: async (txHex: string): Promise<string> => {
      providerSubmitCalls.push(txHex)
      if (options.providerSubmit) return options.providerSubmit(txHex)
      const err = typeof options.submitError === 'function' ? options.submitError() : options.submitError
      if (err) throw err
      submittedTxs.push(txHex)
      return cst.Transaction.fromCbor(cst.HexBlob(txHex)).getId()
    },
  })

  const brewed = MeshWallet.brew()
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(' ')
  const meshWallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: 'mnemonic', words },
  })
  await meshWallet.init()
  const walletAddress = await meshWallet.getChangeAddress()
  const ownerPkh = deserializeAddress(walletAddress).pubKeyHash

  const wallet: ConnectedWallet = {
    getNetworkId: async () => options.walletNetworkId ?? 0,
    getChangeAddress: async () => walletAddress,
    getLovelace: async () => '50000000',
    getUtxos: async () => {
      if (options.onWalletUtxos) await options.onWalletUtxos()
      return meshWallet.getUtxos()
    },
    signTx: async (tx: string, partialSign?: boolean) => {
      signCalls++
      if (options.declineSign) throw { code: 2, info: 'User declined to sign' }
      return meshWallet.signTx(tx, partialSign)
    },
    submitTx: options.omitWalletSubmit
      ? (undefined as unknown as (tx: string) => Promise<string>)
      : async (tx: string) => {
          walletSubmitCalls.push(tx)
          if (options.walletSubmit) return options.walletSubmit(tx)
          const err = typeof options.submitError === 'function' ? options.submitError() : options.submitError
          if (err) throw err
          submittedTxs.push(tx)
          return cst.Transaction.fromCbor(cst.HexBlob(tx)).getId()
        },
  }

  const walletBridge: WalletBridge = {
    listWallets: async () => [{ id: 'lace', name: 'Lace' }],
    enable: async () => wallet,
    isEnabled: async () => true,
  }

  const settingsRef = settingsRefFor(DEPLOYMENT, 0)
  const config: VigilConfig = {
    operator: { kind: 'key', hash: '22'.repeat(28) },
    paused: options.paused ?? false,
    groups: options.groups ?? {
      core: [POOL_A_HASH, POOL_B_HASH],
      eco: [POOL_C_HASH],
    },
  }
  const settingsUtxo: UTxO = {
    input: { txHash: '22'.repeat(32), outputIndex: 0 },
    output: {
      address: settingsRef.address,
      amount: [
        { unit: 'lovelace', quantity: '5000000' },
        { unit: settingsRef.policyId + settingsRef.tokenName, quantity: '1' },
      ],
      plutusData: serializeData(
        settingsDatumToData({
          current: vigilSettingsData(config),
          next: null,
          nextApply: null,
        }),
        'Mesh',
      ),
    },
  }
  fetcher.addUTxOs([
    settingsUtxo,
    {
      input: { txHash: '33'.repeat(32), outputIndex: 0 },
      output: { address: walletAddress, amount: [{ unit: 'lovelace', quantity: '40000000' }] },
    },
    {
      input: { txHash: '33'.repeat(32), outputIndex: 1 },
      output: { address: walletAddress, amount: [{ unit: 'lovelace', quantity: '10000000' }] },
    },
  ])

  const defaultMetrics: Record<string, PoolMetrics> = {
    [POOL_A]: makePool({ id: POOL_A, ticker: 'ALPH', recent: recent(0.03) }),
    [POOL_B]: makePool({ id: POOL_B, ticker: 'BETA', recent: recent(0.04) }),
    [POOL_C]: makePool({ id: POOL_C, ticker: 'ECOP', recent: recent(0.035) }),
    ...options.poolMetrics,
  }
  const poolSource: PoolSource = {
    fetchPools: async (ids) =>
      ids.map((id) => {
        const bech32 = id.startsWith('pool1') ? id : serializePoolId(id)
        return defaultMetrics[bech32] ?? makePool({ id: bech32 })
      }),
  }

  const stubFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.pathname.includes('/metadata/txs/labels/84445')) {
      return new Response(JSON.stringify(options.metadataEntries ?? []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const storage = makeMemoryStorage()
  let poolFetches = 0
  let blockFetches = 0
  let settingsFetches = 0
  const origFetchLatestBlock = provider.fetchLatestBlock!.bind(provider)
  provider.fetchLatestBlock = async () => {
    blockFetches++
    return origFetchLatestBlock()
  }
  const origFetchAddressUTxOs = provider.fetchAddressUTxOs.bind(provider)
  provider.fetchAddressUTxOs = async (addr, asset) => {
    if (addr === settingsRef.address) settingsFetches++
    return origFetchAddressUTxOs(addr, asset)
  }
  const countedPoolSource: PoolSource = {
    fetchPools: async (ids) => {
      poolFetches++
      return poolSource.fetchPools(ids)
    },
  }
  const api = createLiveApi({
    deployment: DEPLOYMENT,
    getProviderConfig: () => ({ kind: 'blockfrost', projectId: 'preprod_test_key' }),
    createProvider: () => provider,
    createPoolSource: () => countedPoolSource,
    walletBridge,
    storage,
    fetch: stubFetch,
    confirmIntervalMs: 1,
    confirmTimeoutMs: options.confirmTimeoutMs,
    submitTimeoutMs: options.submitTimeoutMs,
  })

  return {
    api,
    fetcher,
    provider,
    walletBridge,
    ownerPkh,
    walletAddress,
    settingsRef,
    accountInfos,
    storage,
    submittedTxs,
    walletSubmitCalls,
    providerSubmitCalls,
    counts: () => ({ poolFetches, blockFetches, settingsFetches, accountStatusReads, signCalls }),
  }
}

describe('Provider storage, devnet guards, and setup', () => {
  it('refuses to create or connect the built-in devnet wallet off yaci and exposes it only on yaci', async () => {
    const dummyProvider = { fetchAddressUTxOs: async () => [] } as unknown as VigilProvider
    for (const cfg of [
      null,
      { kind: 'koios' as const },
      { kind: 'blockfrost' as const, projectId: 'preprod_abc' },
      { kind: 'demeter' as const, apiKey: 'dmtr_blockfrost1_test' },
    ]) {
      await expect(createDevnetWallet({ config: cfg, provider: dummyProvider })).rejects.toThrow(
        /only available on a local Yaci devnet/,
      )
    }

    const h = await setupFakeChain({})
    expect((await h.api.detectWallets()).some((w) => w.id === DEVNET_WALLET_ID)).toBe(false)
    await expect(h.api.connect(DEVNET_WALLET_ID)).rejects.toThrow(/only available on a local Yaci devnet/)

    const preprodApi = createLiveApi({
      deployment: { ...defaultDeployment, network: 'preprod' },
      storage: makeMemoryStorage(),
      getProviderConfig: () => ({ kind: 'blockfrost', projectId: 'preprod_abc' }),
    })
    expect((await preprodApi.detectWallets()).some((w) => w.id === DEVNET_WALLET_ID)).toBe(false)

    // A production build (`__VIGIL_DEVNET_PROXY__ === false`) with `VITE_INDEXER_URL=/yaci-api`
    // must NOT offer the devnet wallet or mark the app as devnet.
    const builtProxyPathApi = createLiveApi({
      deployment: { ...defaultDeployment, network: 'preprod' },
      storage: makeMemoryStorage(),
      getProviderConfig: () => ({ kind: 'yaci', url: '/yaci-api' }),
    })
    expect(builtProxyPathApi.getSetupStatus().isDevnet).toBeUndefined()
    expect((await builtProxyPathApi.detectWallets()).some((w) => w.id === DEVNET_WALLET_ID)).toBe(false)
    await expect(builtProxyPathApi.connect(DEVNET_WALLET_ID)).rejects.toThrow(/only available on a local Yaci devnet/)

    // A loopback Yaci URL always counts as a local devnet and offers the built-in devnet wallet.
    const devnetApi = createLiveApi({
      deployment: { ...defaultDeployment, network: 'preprod' },
      storage: makeMemoryStorage(),
      getProviderConfig: () => ({ kind: 'yaci', url: 'http://127.0.0.1:8080/api/v1' }),
    })
    const devnetWallets = await devnetApi.detectWallets()
    expect(devnetWallets[0]).toEqual({ id: DEVNET_WALLET_ID, name: DEVNET_WALLET_LABEL })
  })

  it('keeps static landing/how example fees aligned with vigil-off-chain and validates Blockfrost network prefix', () => {
    expect(EXAMPLE_FEE_LOVELACE).toBe(vigilFee(EXAMPLE_REWARDS_LOVELACE))
    expect(SMALL_EXAMPLE_FEE_LOVELACE).toBe(vigilFee(SMALL_EXAMPLE_REWARDS_LOVELACE))

    expect(() =>
      createChainProvider({ kind: 'blockfrost', projectId: 'mainnet_abc123' }, 'preprod'),
    ).toThrow(/must match network "preprod"/)
    expect(() =>
      createChainProvider({ kind: 'blockfrost', projectId: 'preprod_abc123' }, 'preprod'),
    ).not.toThrow()
  })

  it('stores provider settings in localStorage and redacts unreachable errors without leaking URLs', () => {
    const storage = makeMemoryStorage()
    expect(loadStoredProvider(storage)).toBeNull()
    saveStoredProvider({ kind: 'blockfrost', projectId: 'preprod_secret_123' }, storage)
    expect(loadStoredProvider(storage)).toEqual({ kind: 'blockfrost', projectId: 'preprod_secret_123' })
    clearStoredProvider(storage)
    expect(loadStoredProvider(storage)).toBeNull()

    expect(loadEnvProvider({ VITE_KOIOS_TOKEN: 'tok' })).toEqual({ kind: 'koios', url: undefined, token: 'tok' })
    const err = formatBrowserProviderError(new TypeError('Failed to fetch'), {
      kind: 'blockfrost-url',
      url: 'https://private-secret-key.example/api/v0',
    })
    expect(err.message).toContain('Could not reach Blockfrost (URL) provider')
    expect(err.message).not.toContain('private-secret-key')
  })

  it('routes public Koios URLs through the local browser proxy and leaves custom URLs and Node runs untouched', () => {
    const origin = 'http://localhost:5180'
    expect(koiosBaseUrl({ kind: 'koios' }, 'preprod', origin)).toBe(`${origin}/koios/preprod`)
    expect(koiosBaseUrl({ kind: 'koios', url: `${KOIOS_PUBLIC_URLS.preprod}/` }, 'preprod', origin)).toBe(
      `${origin}/koios/preprod`,
    )
    expect(koiosBaseUrl({ kind: 'koios' }, 'mainnet', origin)).toBe(`${origin}/koios/mainnet`)
    expect(koiosBaseUrl({ kind: 'koios' }, 'preview', origin)).toBe(`${origin}/koios/preview`)
    expect(koiosBaseUrl({ kind: 'koios', url: 'https://my-koios.example/api/v1/' }, 'preprod', origin)).toBe(
      'https://my-koios.example/api/v1',
    )
    // Outside a browser (Vitest / Node), public URLs stay direct.
    expect(koiosBaseUrl({ kind: 'koios' }, 'preprod', undefined)).toBe(KOIOS_PUBLIC_URLS.preprod)

    // Metadata source uses the proxied URL and keeps bearer token when supplied.
    expect(createBrowserMetadataSource({ kind: 'koios', token: 'jwt-tok' }, 'preprod', origin)).toEqual({
      kind: 'koios',
      url: `${origin}/koios/preprod`,
      token: 'jwt-tok',
    })

    // Chain provider strips MeshJS 2.0.1's `Bearer undefined` when no token is given, and keeps real tokens.
    const noTok = createChainProvider({ kind: 'koios' }, 'preprod', origin) as unknown as {
      _axiosInstance?: { defaults?: { baseURL?: string; timeout?: number; headers?: Record<string, unknown> } }
    }
    expect(noTok._axiosInstance?.defaults?.baseURL).toBe(`${origin}/koios/preprod`)
    expect(noTok._axiosInstance?.defaults?.headers?.Authorization).toBeUndefined()
    expect(noTok._axiosInstance?.defaults?.timeout).toBeGreaterThan(0)

    const withTok = createChainProvider({ kind: 'koios', token: 'jwt-tok' }, 'preprod', origin) as unknown as {
      _axiosInstance?: { defaults?: { baseURL?: string; headers?: Record<string, unknown> } }
    }
    expect(withTok._axiosInstance?.defaults?.baseURL).toBe(`${origin}/koios/preprod`)
    expect(withTok._axiosInstance?.defaults?.headers?.Authorization).toBe('Bearer jwt-tok')

    // Pool source uses proxied URL in browser.
    let requestedUrl = ''
    const src = createBrowserPoolSource(
      { kind: 'koios' },
      'preprod',
      async (input) => {
        requestedUrl = String(input)
        return new Response(JSON.stringify([]), { status: 200 })
      },
      origin,
    )
    expect(src).not.toBeNull()
    void src!.fetchPools([POOL_A]).catch(() => {})
    expect(requestedUrl).toBe(`${origin}/koios/preprod/pool_info`)
  })

  it('maps stale or broken provider responses to one plain message without hiding normal errors', () => {
    const cfg = { kind: 'koios' as const }
    const cases: unknown[] = [
      new Error('Transaction rejected: All inputs are spent. Transaction has probably already been included'),
      new Error('TxSubmitFail ... Network.Socket.connect: <socket: 11>: does not exist (No such file or directory)'),
      new Error('Vigil Settings UTxO not found on preprod.'),
      new Error('no UTxOs are given for the payer addr_test1...; a provider may answer a failed request with an empty list'),
      '{}',
      new Error('{}'),
      new Error('Koios /pool_info failed with HTTP 503: Service Unavailable'),
      new Error('wrapper', { cause: new Error('All inputs are spent') }),
    ]
    for (const c of cases) {
      expect(formatBrowserProviderError(c, cfg).message).toBe(PROVIDER_TROUBLE_MESSAGE)
    }
    const normal = formatBrowserProviderError(new Error('Minimum deposit is 5 ADA.'), cfg)
    expect(normal.message).toBe('Minimum deposit is 5 ADA.')
  })

  it('reports a missing deployment cleanly without crashing', async () => {
    const unset = {
      ...defaultDeployment,
      seedUtxo: { txHash: '0'.repeat(64), outputIndex: 0 },
      authKeyHash: '0'.repeat(56),
      treasury: '',
    }
    expect(isDeploymentConfigured(unset)).toBe(false)
    expect(isDeploymentConfigured(defaultDeployment)).toBe(true)
    const api = createLiveApi({
      deployment: unset,
      getProviderConfig: () => ({ kind: 'koios' }),
      storage: makeMemoryStorage(),
    })
    expect(api.getSetupStatus()).toEqual({
      network: 'preprod',
      deployed: false,
      hasProvider: true,
      providerLabel: 'Koios',
    })
    await expect(api.getGroups()).rejects.toThrow(/not deployed on preprod yet/i)
  })

  it('reports missing provider cleanly when neither localStorage nor env configures one', async () => {
    const api = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => null,
      storage: makeMemoryStorage(),
    })
    expect(api.getSetupStatus()).toEqual({
      network: 'preprod',
      deployed: true,
      feeBps: DEPLOYMENT.feeBps,
      hasProvider: false,
      providerLabel: null,
    })
    await expect(api.getGroups()).rejects.toThrow(/No chain provider configured/i)
  })
})

describe.runIf(hasBundledBlueprint())('devnet pool snapshots and open eligibility (offline)', () => {
  it('reads the indexer state from devnet health independently of service liveness', async () => {
    const env = await setupFakeChain({})
    const api = createLiveApi({
      deployment: DEPLOYMENT, storage: env.storage, devnetServiceUrl: '/devnet-api',
      getProviderConfig: () => ({ kind: 'yaci', url: 'http://127.0.0.1/api/v1' }),
      createProvider: () => env.provider,
      fetch: async (url) => {
        expect(url).toBe('/devnet-api/health')
        return Response.json({ ok: true, epoch: 100, epochSlot: 59, indexer: { state: 'stalled' } })
      },
    })
    await expect(api.getEpochTiming!()).resolves.toMatchObject({ epoch: 100, epochSlot: 59, indexerState: 'stalled' })
  })

  const keel: SerializedSimPool = {
    id: POOL_A, hash: POOL_A_HASH, ticker: 'KEEL', name: 'Keel Stake',
    producing: false, simState: 'healthy', retired: false, retiringEpoch: null,
    saturation: 0.4, margin: 0.02, fixedCost: '170000000', pledge: '100000000000',
    pledgeMet: true, recent: recent(0, 0),
  }
  const reef: SerializedSimPool = {
    ...keel, id: POOL_B, hash: POOL_B_HASH, ticker: 'REEF', name: 'Reef Pool', producing: true, recent: recent(0.031),
  }
  const stoppedReef: SerializedSimPool = {
    ...reef, simState: 'stopped',
    recent: reef.recent.map((row, i) => i < 2 ? { ...row, blocks: 0, delegatorReturn: 0 } : row),
  }
  const gull: SerializedSimPool = {
    ...reef, id: POOL_C, hash: POOL_C_HASH, ticker: 'GULL', name: 'Gull Pool', recent: recent(0.029),
  }

  async function setupSimulatedApi(readPools?: () => SerializedSimPool[] | Promise<SerializedSimPool[]>) {
    let walletUtxoReads = 0
    const env = await setupFakeChain({
      groups: { green: [POOL_A_HASH, POOL_B_HASH, POOL_C_HASH] },
      onWalletUtxos: async () => { walletUtxoReads++ },
    })
    const api = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => ({ kind: 'yaci', url: 'http://127.0.0.1/api/v1' }),
      networkInput: 'preprod',
      devnetServiceUrl: readPools ? 'http://127.0.0.1/simulator' : null,
      createProvider: () => env.provider,
      walletBridge: env.walletBridge,
      storage: env.storage,
      fetch: async (url) => {
        if (!readPools) throw new Error('Unexpected request without a simulator')
        expect(url).toBe('http://127.0.0.1/simulator/pools')
        const snapshot: SimulatorPoolsResponse = { epoch: 330, simulated: true, pools: await readPools() }
        return new Response(JSON.stringify(snapshot))
      },
    })
    return {
      api,
      counts: () => ({
        ...env.counts(),
        walletUtxoReads,
        submitCalls: env.walletSubmitCalls.length + env.providerSubmitCalls.length,
      }),
    }
  }

  it('rejects a successful partial snapshot rather than recommending missing KEEL over GULL', async () => {
    let pools = [stoppedReef, gull]
    const { api } = await setupSimulatedApi(() => pools)
    // No groups are published from this response, so the missing pool cannot be a default or next in line.
    await expect(api.getGroups()).rejects.toThrow('Devnet pool data is incomplete')

    pools = [keel, stoppedReef, gull]
    const [green] = await api.getGroups()
    expect(green!.pools[0]?.ticker).toBe('GULL')
    expect(green!.pools.filter((p) => p.health === 'healthy').map((p) => p.ticker)).toEqual(['GULL'])
  })

  it('does not fabricate eligible pools when no devnet metrics service is configured', async () => {
    const { api } = await setupSimulatedApi()
    await expect(api.getGroups()).rejects.toThrow('Devnet pool metrics are unavailable')
  })

  it('checks live devnet eligibility before building an open review without substituting another pool', async () => {
    let pools = [keel, reef, gull]
    const { api, counts } = await setupSimulatedApi(() => pools)
    await api.connect('lace')
    const [green] = await api.getGroups()
    expect(green!.pools[0]?.ticker).toBe('REEF')

    pools = [keel, stoppedReef, gull]
    await expect(api.buildTx('open', { groupId: 'green', poolId: reef.id })).rejects.toThrow('This pool is no longer eligible')
    await expect(api.open('green', reef.id)).rejects.toMatchObject({ name: REVIEW_EXPIRED })
    await expect(api.open('green', gull.id)).rejects.toMatchObject({ name: REVIEW_EXPIRED })
    expect(counts().signCalls).toBe(0)
  })

  it.each([
    { change: 'stops the reviewed pool', next: [keel, stoppedReef, gull], detail: 'no longer eligible' },
    { change: 'omits a Settings member', next: [reef, gull], detail: 'could not verify' },
  ])('expires a successfully built Open review when the next snapshot $change', async ({ next, detail }) => {
    let pools = [keel, reef, gull]
    const { api, counts } = await setupSimulatedApi(() => pools)
    await api.connect('lace')
    // Include a cached healthy response to ensure confirmation explicitly bypasses it.
    await api.getGroups()
    const quote = await api.buildTx('open', { groupId: 'green', poolId: reef.id })
    expect(quote.networkFeeLovelace).toBeGreaterThan(0n)

    pools = next
    await expect(api.open('green', reef.id)).rejects.toMatchObject({
      name: DEVNET_OPEN_REVIEW_EXPIRED,
      message: expect.stringContaining(detail),
    })
    expect(counts()).toMatchObject({ signCalls: 0, submitCalls: 0 })

    // Recovery cannot make the expired review usable again or substitute GULL for it.
    pools = [keel, reef, gull]
    await expect(api.open('green', reef.id)).rejects.toMatchObject({ name: REVIEW_EXPIRED })
    await expect(api.open('green', gull.id)).rejects.toMatchObject({ name: REVIEW_EXPIRED })
    expect(counts()).toMatchObject({ signCalls: 0, submitCalls: 0 })
  })

  it('rechecks and signs an eligible reviewed pool without rebuilding the transaction', async () => {
    let reads = 0
    const { api, counts } = await setupSimulatedApi(() => {
      reads++
      return [keel, reef, gull]
    })
    await api.connect('lace')
    // GULL remains eligible even though REEF has a higher return. Only the reviewed pool matters.
    await api.buildTx('open', { groupId: 'green', poolId: gull.id })
    const readsAtReview = reads
    const utxosAtReview = counts().walletUtxoReads
    expect(utxosAtReview).toBeGreaterThan(0)
    await expect(api.open('green', gull.id)).resolves.toMatchObject({ txHash: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(reads).toBe(readsAtReview + 1)
    expect(counts()).toMatchObject({ signCalls: 1, submitCalls: 1, walletUtxoReads: utxosAtReview })
  })

  it.each(['cache invalidation', 'same-key replacement'])('does not sign when %s races the eligibility check', async (change) => {
    let checking!: () => void
    const started = new Promise<void>((resolve) => { checking = resolve })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let holdNextRead = false
    const { api, counts } = await setupSimulatedApi(async () => {
      if (holdNextRead) {
        holdNextRead = false
        checking()
        await gate
      }
      return [keel, reef, gull]
    })
    const opts = { groupId: 'green', poolId: reef.id }
    await api.connect('lace')
    await api.buildTx('open', opts)
    holdNextRead = true
    const confirming = api.open(opts.groupId, opts.poolId)
    await Promise.race([started, confirming.then(() => { throw new Error('Signed before checking eligibility') })])
    try {
      if (change === 'cache invalidation') api.invalidateCache?.()
      else await api.buildTx('open', opts)
    } finally {
      release()
    }
    await expect(confirming).rejects.toMatchObject({ name: REVIEW_EXPIRED })
    expect(counts()).toMatchObject({ signCalls: 0, submitCalls: 0 })
  })
})

describe.runIf(hasBundledBlueprint())('liveApi mapping, discovery, fees, and error handling (offline)', () => {
  it('finds an active account in a non-first Settings group and also detects a closed account holding ADA', async () => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    expect(session.network).toBe('preprod')

    const ecoDerived = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'eco',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    env.accountInfos.set(ecoDerived.rewardAddress, {
      active: true,
      poolId: POOL_C,
      balance: '10000000000',
      rewards: '5000000',
      withdrawals: '0',
    })
    env.fetcher.addUTxOs([
      {
        input: { txHash: '44'.repeat(32), outputIndex: 0 },
        output: {
          address: ecoDerived.baseAddress,
          amount: [{ unit: 'lovelace', quantity: '10000000000' }],
        },
      },
    ])

    const openAcc = await env.api.getAccount(session)
    expect(openAcc).not.toBeNull()
    expect(openAcc!.status).toBe('open')
    expect(openAcc!.group.id).toBe('eco')
    expect(openAcc!.pool.id).toBe(POOL_C)
    expect(openAcc!.lovelace).toBe(10_000_000_000n)
    expect(openAcc!.rewardsLovelace).toBe(5_000_000n)

    // Deregister the stake credential while ADA stays at the base address -> closed account state.
    env.accountInfos.set(ecoDerived.rewardAddress, {
      active: false,
      poolId: '',
      balance: '0',
      rewards: '0',
      withdrawals: '0',
    })
    env.api.invalidateCache?.()
    const closedAcc = await env.api.getAccount(session)
    expect(closedAcc).not.toBeNull()
    expect(closedAcc!.status).toBe('closed')
    expect(closedAcc!.lovelace).toBe(10_000_000_000n)
  })

  it('can recheck a wallet without restoring a stored CIP-30 connection', async () => {
    const env = await setupFakeChain({})
    env.storage.setItem('vigil.wallet.v1', JSON.stringify({ id: 'lace', name: 'Lace' }))
    let enableCalls = 0
    const enable = env.walletBridge.enable.bind(env.walletBridge)
    env.walletBridge.enable = async (id) => { ++enableCalls; return enable(id) }
    expect(await env.api.getSession({ restore: false })).toBeNull()
    expect(enableCalls).toBe(0)
  })

  it('retains the restored devnet handle when the balance fails after initial funding', async () => {
    const env = await setupFakeChain({})
    env.storage.setItem('vigil.wallet.v1', JSON.stringify({ id: DEVNET_WALLET_ID }))
    let reads = 0
    let topUps = 0
    const addresses = new Set<string>()
    env.provider.fetchAddressUTxOs = async (address) => {
      addresses.add(address)
      ++reads
      if (reads === 1) return [] // Verified empty, followed by one successful faucet request.
      if (reads === 3 || reads === 4) throw new Error('TimeoutError')
      return [{
        input: { txHash: '44'.repeat(32), outputIndex: 0 },
        output: { address, amount: [{ unit: 'lovelace', quantity: '10000000000' }] },
      }]
    }
    const api = createLiveApi({
      deployment: DEPLOYMENT, storage: env.storage, devnetServiceUrl: '/devnet-api',
      getProviderConfig: () => ({ kind: 'yaci', url: 'http://127.0.0.1/api/v1' }),
      createProvider: () => env.provider,
      fetch: async () => { ++topUps; return new Response('', { status: 200 }) },
    })
    await expect(api.getSession()).rejects.toThrow('TimeoutError')
    await expect(api.getSession()).rejects.toThrow('TimeoutError') // Remount with active handle.
    await expect(api.getSession({ restore: false })).resolves.toMatchObject({ walletId: DEVNET_WALLET_ID, lovelace: 10_000_000_000n })
    expect(reads).toBe(5)
    expect(addresses.size).toBe(1)
    expect(topUps).toBe(1)
    expect(env.submittedTxs).toHaveLength(0)
  })

  it('never supplies an empty balance when the verified account UTxO read fails', async () => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const account = deriveAccount({
      ownerKeyHash: env.ownerPkh, settingsPolicy: env.settingsRef.policyId,
      settingsTokenName: SETTINGS_TOKEN_NAME, group: 'core', feeBps: DEPLOYMENT.feeBps, treasury: TREASURY,
    }, 0)
    env.accountInfos.set(account.rewardAddress, {
      active: true, poolId: POOL_A, balance: '0', rewards: '0', withdrawals: '0',
    })
    const read = env.provider.fetchAddressUTxOs.bind(env.provider)
    let failing = true
    env.provider.fetchAddressUTxOs = async (address, asset) => {
      if (failing && address === account.baseAddress) throw new Error('Checking balance timed out')
      return read(address, asset)
    }
    await expect(env.api.getAccount(session)).rejects.toThrow()
    failing = false
    const fresh = await env.api.getAccount(session)
    expect(fresh).toMatchObject({ address: account.baseAddress, status: 'open', lovelace: 0n })
  })

  it.each(['address', 'network', 'unexpected network ID'])('blocks both deposit attempts after a %s change under the same wallet ID', async (change) => {
    const options = { walletNetworkId: 0 }
    const env = await setupFakeChain(options)
    let enableCalls = 0
    let currentAddress = env.walletAddress
    const enable = env.walletBridge.enable.bind(env.walletBridge)
    env.walletBridge.enable = async (id) => {
      ++enableCalls
      return { ...(await enable(id)), getChangeAddress: async () => currentAddress }
    }
    const session = await env.api.connect('lace')
    const account = deriveAccount({
      ownerKeyHash: env.ownerPkh, settingsPolicy: env.settingsRef.policyId,
      settingsTokenName: SETTINGS_TOKEN_NAME, group: 'core', feeBps: DEPLOYMENT.feeBps, treasury: TREASURY,
    }, 0)
    env.accountInfos.set(account.rewardAddress, {
      active: true, poolId: POOL_A, balance: '0', rewards: '0', withdrawals: '0',
    })
    const lovelace = 10_000_000n
    const depositTarget = { ...session, accountAddress: account.baseAddress }
    await env.api.getAccount(session) // Populate the previously matched account.
    await expect(env.api.buildTx('deposit', { lovelace, depositTarget: { ...depositTarget, accountAddress: session.address } }))
      .rejects.toThrow(/verify the deposit account/)
    await env.api.buildTx('deposit', { lovelace, depositTarget })
    if (change === 'address') currentAddress = TREASURY
    else options.walletNetworkId = change === 'network' ? 1 : 2
    await expect(env.api.deposit(lovelace, depositTarget)).rejects.toThrow(/wallet changed/)
    await expect(env.api.buildTx('deposit', { lovelace, depositTarget })).rejects.toThrow(/wallet changed/)
    expect(enableCalls).toBe(1)
    expect(env.counts().signCalls).toBe(0)
    expect(env.submittedTxs).toHaveLength(0)
  })

  it('computes exact fee previews against vigil-off-chain (including ledger minimum raise and full vs partial reclaim)', async () => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const coreDerived = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    env.accountInfos.set(coreDerived.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000000',
      rewards: '8000000', // 5% = 0.4 ADA < minFee (~1.14 ADA), so raised to exact minCoin
      withdrawals: '0',
    })
    env.fetcher.addUTxOs([
      {
        input: { txHash: '45'.repeat(32), outputIndex: 0 },
        output: {
          address: coreDerived.baseAddress,
          amount: [{ unit: 'lovelace', quantity: '10000000000' }],
        },
      },
    ])

    const account = (await env.api.getAccount(session))!
    expect(account.minFeeLovelace).toBeGreaterThan(1_000_000n)
    expect(vigilFee(0n, 500, account.minFeeLovelace)).toBe(0n)
    expect(vigilFee(8_000_000n, 500, account.minFeeLovelace)).toBe(
      feeOutputLovelace(8_000_000n, 500, account.minFeeLovelace),
    )
    expect(vigilFee(60_000_000n, 500, account.minFeeLovelace)).toBe(calculateFee(60_000_000n, 500))

    // The offline submitter records CBOR without consuming UTxOs, so each review sees the same inputs.
    const walletUtxos = await env.fetcher.fetchAddressUTxOs(env.walletAddress)
    const readFlow = () => {
      const body = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs.at(-1)!)).toCore().body
      const walletIn = body.inputs.reduce((sum, input) => {
        const utxo = walletUtxos.find((u) => u.input.txHash === input.txId && u.input.outputIndex === input.index)
        return sum + BigInt(utxo?.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0')
      }, 0n)
      const paidTo = (address: string) => body.outputs.filter((o) => o.address === address)
        .reduce((sum, o) => sum + o.value.coins, 0n)
      const rewards = (body.withdrawals ?? []).reduce((sum, w) => sum + w.quantity, 0n)
      return { body, walletIn, paidTo, rewards, net: paidTo(env.walletAddress) - walletIn }
    }

    const builtWd = await env.api.buildTx('withdraw')
    await env.api.withdraw()
    const wd = readFlow()
    expect(builtWd.networkFeeLovelace).toBeGreaterThan(0n)
    expect(builtWd.networkFeeLovelace).toBe(wd.body.fee)
    expect(builtWd.vigilFeeLovelace).toBe(account.minFeeLovelace)
    expect(wd.paidTo(TREASURY)).toBe(account.minFeeLovelace)
    expect(builtWd.withdrawnLovelace).toBe(8_000_000n)
    expect(builtWd.withdrawnLovelace).toBe(wd.rewards)
    const wdQuote = withdrawQuote(account, builtWd.networkFeeLovelace, builtWd.vigilFeeLovelace, builtWd.withdrawnLovelace)
    expect(wdQuote.lines[0]?.lovelace).toBe(wd.rewards)
    expect(wdQuote.feeLovelace).toBe(account.minFeeLovelace)
    expect(wdQuote.totalLovelace).toBe(8_000_000n - account.minFeeLovelace - wd.body.fee)
    expect(wdQuote.totalLovelace).toBe(wd.net)

    const partAmount = 3_000_000_000n
    const builtPart = await env.api.buildTx('reclaim', partAmount)
    await env.api.reclaim(partAmount)
    const part = readFlow()
    const partRec = reclaimQuote(account, partAmount, builtPart.networkFeeLovelace)
    const leftInAccount = part.paidTo(coreDerived.baseAddress)
    expect(leftInAccount).toBe(account.lovelace - partAmount)
    expect(partRec.lines[0]?.lovelace).toBe(account.lovelace - leftInAccount)
    expect(part.body.outputs.some((o) => o.address === env.walletAddress && o.value.coins === partAmount)).toBe(true)
    expect(part.walletIn).toBeGreaterThan(0n)
    expect(builtPart.networkFeeLovelace).toBe(part.body.fee)
    expect(partRec.totalLovelace).toBe(partAmount - part.body.fee)
    expect(partRec.totalLovelace).toBe(part.net)
    expect(builtPart.reclaimAmounts).toEqual({ grossLovelace: partAmount, netLovelace: part.net })
    expect((await env.api.getPendingTx())?.lovelace).toBe(part.net)

    const builtFull = await env.api.buildTx('reclaim', { lovelace: 'all' })
    await env.api.reclaim('all')
    const full = readFlow()
    const fullRec = reclaimQuote(account, account.lovelace, builtFull.networkFeeLovelace)
    expect(full.paidTo(coreDerived.baseAddress)).toBe(0n)
    expect(full.walletIn).toBe(0n)
    expect(builtFull.networkFeeLovelace).toBe(full.body.fee)
    expect(fullRec.lines[0]?.lovelace).toBe(full.paidTo(env.walletAddress) + full.body.fee)
    expect(full.paidTo(env.walletAddress)).toBe(account.lovelace - full.body.fee)
    expect(fullRec.totalLovelace).toBe(full.net)
    expect(builtFull.reclaimAmounts).toEqual({ grossLovelace: account.lovelace, netLovelace: full.net })
    expect((await env.api.getPendingTx())?.lovelace).toBe(full.net)

    const builtClose = await env.api.buildTx('close')
    await env.api.close()
    const close = readFlow()
    const clQuote = closeQuote(account, builtClose.networkFeeLovelace, builtClose.vigilFeeLovelace, builtClose.withdrawnLovelace)
    expect(builtClose.networkFeeLovelace).toBe(close.body.fee)
    expect(builtClose.withdrawnLovelace).toBe(8_000_000n)
    expect(clQuote.lines[0]?.lovelace).toBe(close.rewards)
    expect(clQuote.feeLovelace).toBe(account.minFeeLovelace)
    expect(close.paidTo(TREASURY)).toBe(account.minFeeLovelace)
    expect(clQuote.lines.find((l) => l.label === 'Deposit refunded')?.lovelace).toBe(account.depositLovelace)
    expect(clQuote.totalLovelace).toBe(close.rewards + account.depositLovelace - account.minFeeLovelace - close.body.fee)
    expect(clQuote.totalLovelace).toBe(close.net)

    // Pre-net records remain trackable, but their old gross request cannot be labelled net.
    const oldTxHash = '45'.repeat(32)
    env.storage.setItem('vigil.pending.v1', JSON.stringify({ kind: 'reclaim', txHash: oldTxHash, lovelace: partAmount.toString() }))
    expect(await env.api.getPendingTx()).toEqual({ kind: 'reclaim', txHash: oldTxHash, lovelace: undefined })
  })

  it.each([true, false])('rejects a Max review when the set of account inputs changes (arrival = %s)', async (arrives) => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const derived = deriveAccount({ ownerKeyHash: env.ownerPkh, settingsPolicy: env.settingsRef.policyId,
      settingsTokenName: SETTINGS_TOKEN_NAME, group: 'core', feeBps: DEPLOYMENT.feeBps, treasury: TREASURY }, 0)
    env.accountInfos.set(derived.rewardAddress, { active: true, poolId: POOL_A, balance: '10000000', rewards: '0', withdrawals: '0' })
    const input = (index: number, quantity: string): UTxO => ({
      input: { txHash: '46'.repeat(32), outputIndex: index },
      output: { address: derived.baseAddress, amount: [{ unit: 'lovelace', quantity }] },
    })
    const first = input(0, '6000000')
    const second = input(1, '4000000')
    const extra = input(2, '5000000')
    let accountInputs = [first, second]
    const originalFetch = env.fetcher.fetchAddressUTxOs.bind(env.fetcher)
    env.fetcher.fetchAddressUTxOs = async (...args) => args[0] === derived.baseAddress
      ? accountInputs : originalFetch(...args)
    await env.api.getAccount(session)
    const firstReview = await env.api.buildTx('reclaim', { lovelace: 'all' })
    expect(firstReview.reclaimAmounts?.grossLovelace).toBe(10_000_000n)

    accountInputs = arrives ? [first, second, extra] : [first]
    await expect(env.api.reclaim('all', firstReview.reclaimAmounts)).rejects.toMatchObject({
      name: REVIEW_EXPIRED, message: RECLAIM_BALANCE_CHANGED_MESSAGE,
    })
    expect(env.counts().signCalls).toBe(0)
    expect(env.submittedTxs).toHaveLength(0)

    env.api.invalidateCache?.()
    await env.api.getAccount(session)
    const fresh = await env.api.buildTx('reclaim', { lovelace: 'all' })
    const grossLovelace = arrives ? 15_000_000n : 6_000_000n
    const netLovelace = grossLovelace - fresh.networkFeeLovelace
    expect(fresh.reclaimAmounts).toEqual({ grossLovelace, netLovelace })
    await env.api.reclaim('all', fresh.reclaimAmounts)
    expect(env.counts().signCalls).toBe(1)
    const signed = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[0]!)).toCore().body
    expect(signed.inputs).toHaveLength(accountInputs.length)
    expect(signed.outputs).toHaveLength(1)
    expect(signed.outputs[0]?.value.coins).toBe(netLovelace)
    expect((await env.api.getPendingTx())?.lovelace).toBe(netLovelace)
  })

  it('builds activity from label 84445 rebalance metadata for this account only and formats reasons via optimizer', async () => {
    const otherHash = '55'.repeat(28)
    const reason = { code: 'retiring' as const, retiringEpoch: 335 }
    const metadataEntries: Array<{ tx_hash: string; json_metadata: unknown }> = []

    const env = await setupFakeChain({
      poolMetrics: {
        [POOL_A]: makePool({ id: POOL_A, ticker: 'ALPH', retiringEpoch: 335 }),
        [POOL_B]: makePool({ id: POOL_B, ticker: 'BETA', recent: recent(0.04) }),
      },
      metadataEntries,
    })
    const session = await env.api.connect('lace')
    const derived = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    metadataEntries.push(
      {
        tx_hash: 'tx_open',
        json_metadata: toIndexerJson(
          encodeOpenMetadata({
            owner: { kind: 'key', hash: env.ownerPkh },
            group: 'core',
            treasury: TREASURY,
            feeBps: 500,
          }),
        ),
      },
      {
        tx_hash: 'tx_mine',
        json_metadata: toIndexerJson(
          encodeRebalanceMetadata({
            accountHash: derived.scriptHash,
            fromPool: POOL_A,
            toPool: POOL_B,
            reason,
            epoch: 330,
          }),
        ),
      },
      {
        tx_hash: 'tx_other_account',
        json_metadata: toIndexerJson(
          encodeRebalanceMetadata({
            accountHash: otherHash,
            fromPool: POOL_A,
            toPool: POOL_B,
            reason,
            epoch: 329,
          }),
        ),
      },
      {
        tx_hash: 'tx_junk',
        json_metadata: { garbage: true },
      },
    )

    env.accountInfos.set(derived.rewardAddress, {
      active: true,
      poolId: POOL_B,
      balance: '10000000000',
      rewards: '0',
      withdrawals: '0',
    })
    const activity = await env.api.getActivity(session)
    expect(activity).toHaveLength(1)
    expect(activity[0]).toEqual({
      txHash: 'tx_mine',
      epoch: 330,
      from: 'ALPH',
      to: 'BETA',
      fromPoolId: POOL_A,
      toPoolId: POOL_B,
      reason: formatDecision({ action: 'move', poolId: 'BETA', reason }),
    })
    // Also verify pools ranking puts eligible BETA before retiring ALPH and uses annualised returns.
    const groups = await env.api.getGroups()
    expect(groups[0]!.rule).toBe("Vigil's default list of curated pools, ranked by recent delegator return.")
    expect(groups[0]!.pools.map((p) => p.ticker)).toEqual(['BETA', 'ALPH'])
    expect(groups[0]!.pools[0]!.health).toBe('healthy')
    expect(groups[0]!.pools[1]!.health).toBe('retiring')
    expect(annualisedReturn(groups[0]!.pools[0]!)).toBeCloseTo(0.04, 6)
    expect(rateText(annualisedReturn(groups[0]!.pools[0]!)!)).toBe('4.00%')
  })

  it('signs the exact reviewed tx on withdraw without rebuilding and commits open to deployment fee and treasury', async () => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const expected = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: DEPLOYMENT.treasury,
      },
      0,
    )

    // 1. Open transaction must use exact deployment feeBps & treasury (checked in cert credential & metadata).
    const openBuilt = await env.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    expect(openBuilt.networkFeeLovelace).toBeGreaterThan(0n)
    await env.api.open('core', POOL_A)
    expect(env.submittedTxs).toHaveLength(1)
    const openCore = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[0]!)).toCore()
    const certScriptHashes = (openCore.body.certificates ?? [])
      .map((c) => ('stakeCredential' in c ? c.stakeCredential?.hash : undefined))
      .filter((h): h is string => typeof h === 'string')
    expect(certScriptHashes).toContain(expected.scriptHash)
    const openMetaRaw = openCore.auxiliaryData?.blob?.get(BigInt(VIGIL_METADATA_LABEL))
    expect(openMetaRaw).toBeDefined()
    const openMeta = decodeVigilMetadata(metadatumToIndexerJson(openMetaRaw))
    expect(openMeta.type).toBe('open')
    if (openMeta.type === 'open') {
      expect(openMeta.feeBps).toBe(DEPLOYMENT.feeBps)
      expect(openMeta.treasury).toBe(DEPLOYMENT.treasury)
      expect(openMeta.group).toBe('core')
    }

    // 2. Withdraw signs what buildTx reviewed (even if chain rewards change before signing),
    //    and actually submits a withdrawal (not a close/deregistration).
    env.accountInfos.set(expected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000000',
      rewards: '8000000',
      withdrawals: '0',
    })
    env.fetcher.addUTxOs([
      {
        input: { txHash: '46'.repeat(32), outputIndex: 0 },
        output: { address: expected.baseAddress, amount: [{ unit: 'lovelace', quantity: '4000000' }] },
      },
      {
        input: { txHash: '46'.repeat(32), outputIndex: 1 },
        output: { address: expected.baseAddress, amount: [{ unit: 'lovelace', quantity: '6000000' }] },
      },
    ])
    env.api.invalidateCache?.()
    await env.api.getAccount(session)

    const wdBuilt = await env.api.buildTx('withdraw')
    expect(wdBuilt.withdrawnLovelace).toBe(8_000_000n)
    const readsAfterBuild = env.counts().accountStatusReads

    // Change rewards on chain while the user is reviewing; withdraw() must sign the reviewed 8 ADA tx, not rebuild.
    env.accountInfos.set(expected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000000',
      rewards: '50000000',
      withdrawals: '0',
    })
    await env.api.withdraw()
    expect(env.counts().accountStatusReads).toBe(readsAfterBuild)
    expect(env.submittedTxs).toHaveLength(2)
    const wdCore = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[1]!)).toCore()
    expect(wdCore.body.withdrawals).toHaveLength(1)
    expect(wdCore.body.withdrawals![0]!.stakeAddress).toBe(expected.rewardAddress)
    expect(wdCore.body.withdrawals![0]!.quantity).toBe(8_000_000n)
    expect(wdCore.body.certificates ?? []).toHaveLength(0)
    expect(wdCore.body.outputs.some((o) => o.address === TREASURY && o.value.coins === wdBuilt.vigilFeeLovelace)).toBe(true)

    // 3. Reclaim "all" drains every UTxO at the account address with no remainder left behind.
    await env.api.buildTx('reclaim', { lovelace: 'all' })
    await env.api.reclaim('all')
    expect(env.submittedTxs).toHaveLength(3)
    const recCore = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[2]!)).toCore()
    expect(recCore.body.outputs.some((o) => o.address === expected.baseAddress)).toBe(false)
    const toWallet = recCore.body.outputs
      .filter((o) => o.address === env.walletAddress)
      .reduce((sum, o) => sum + o.value.coins, 0n)
    expect(toWallet + recCore.body.fee).toBe(10_000_000n)
    expect(toWallet).toBeGreaterThan(9_000_000n)
  })

  it('pins CBOR outputs and certificates for deposit amount, partial reclaim, and close', async () => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const expected = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: DEPLOYMENT.treasury,
      },
      0,
    )
    env.accountInfos.set(expected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '8000000',
      withdrawals: '0',
    })
    env.fetcher.addUTxOs([
      {
        input: { txHash: '47'.repeat(32), outputIndex: 0 },
        output: { address: expected.baseAddress, amount: [{ unit: 'lovelace', quantity: '4000000' }] },
      },
      {
        input: { txHash: '47'.repeat(32), outputIndex: 1 },
        output: { address: expected.baseAddress, amount: [{ unit: 'lovelace', quantity: '6000000' }] },
      },
    ])
    await env.api.getAccount(session)

    // 1. Deposit sends the exact requested amount to the account base address.
    await env.api.buildTx('deposit', 12_000_000n)
    await env.api.deposit(12_000_000n)
    const depCore = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[0]!)).toCore()
    const depToAccount = depCore.body.outputs
      .filter((o) => o.address === expected.baseAddress)
      .reduce((sum, o) => sum + o.value.coins, 0n)
    expect(depToAccount).toBe(12_000_000n)

    // 2. Partial reclaim returns the exact requested amount to wallet and leaves the exact remainder at baseAddress.
    await env.api.buildTx('reclaim', 3_000_000n)
    await env.api.reclaim(3_000_000n)
    const partCore = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[1]!)).toCore()
    const accountInputs = new Map<string, bigint>([
      [`${'47'.repeat(32)}#0`, 4_000_000n],
      [`${'47'.repeat(32)}#1`, 6_000_000n],
    ])
    const spentFromAccount = partCore.body.inputs.reduce(
      (sum, i) => sum + (accountInputs.get(`${i.txId}#${i.index}`) ?? 0n),
      0n,
    )
    const remainderAtAccount = partCore.body.outputs
      .filter((o) => o.address === expected.baseAddress)
      .reduce((sum, o) => sum + o.value.coins, 0n)
    expect(remainderAtAccount).toBeGreaterThan(0n)
    expect(spentFromAccount - remainderAtAccount).toBe(3_000_000n)

    // 3. Close deregisters the account stake credential (not a bare withdraw) and withdraws remaining rewards.
    const closeBuilt = await env.api.buildTx('close')
    await env.api.close()
    const closeCore = cst.Transaction.fromCbor(cst.HexBlob(env.submittedTxs[2]!)).toCore()
    const certs = closeCore.body.certificates ?? []
    expect(certs.length).toBeGreaterThan(0)
    expect(
      certs.some(
        (c) =>
          (c.__typename === 'UnRegistrationCertificate' || c.__typename === 'StakeDeregistrationCertificate') &&
          c.stakeCredential.hash === expected.scriptHash,
      ),
    ).toBe(true)
    expect(closeCore.body.withdrawals).toHaveLength(1)
    expect(closeCore.body.withdrawals![0]!.quantity).toBe(8_000_000n)
    expect(
      closeCore.body.outputs.some((o) => o.address === TREASURY && o.value.coins === closeBuilt.vigilFeeLovelace),
    ).toBe(true)
  })

  it('refuses to sign without a matching, up-to-date prepared transaction (no quiet rebuild)', async () => {
    const assertReviewExpired = async (fn: () => Promise<unknown>) => {
      let caught: unknown
      try {
        await fn()
      } catch (e) {
        caught = e
      }
      expect(isReviewExpired(caught)).toBe(true)
      expect((caught as Error).name).toBe(REVIEW_EXPIRED)
      expect((caught as Error).message).toBe(REVIEW_EXPIRED_MESSAGE)
    }

    // (a) No prior buildTx, option mismatches (open pool / group, deposit amount, wrong kind), and cache invalidation.
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const expected = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: DEPLOYMENT.treasury,
      },
      0,
    )
    env.accountInfos.set(expected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '8000000',
      withdrawals: '0',
    })
    env.fetcher.addUTxOs([
      {
        input: { txHash: '48'.repeat(32), outputIndex: 0 },
        output: { address: expected.baseAddress, amount: [{ unit: 'lovelace', quantity: '10000000' }] },
      },
    ])
    await env.api.getAccount(session)

    // Calling an action before any buildTx throws ReviewExpired without touching the wallet.
    await assertReviewExpired(() => env.api.withdraw())
    expect(env.counts().signCalls).toBe(0)

    // Review open on POOL_A -> calling open on POOL_B or another group or another kind throws ReviewExpired.
    await env.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    await assertReviewExpired(() => env.api.open('core', POOL_B))
    await assertReviewExpired(() => env.api.open('eco', POOL_A))
    await assertReviewExpired(() => env.api.withdraw())
    expect(env.counts().signCalls).toBe(0)

    // Review deposit 10 ADA -> calling deposit 20 ADA throws ReviewExpired.
    await env.api.buildTx('deposit', 10_000_000n)
    await assertReviewExpired(() => env.api.deposit(20_000_000n))
    expect(env.counts().signCalls).toBe(0)

    // Review reclaim amount vs 'all' (both directions) -> ReviewExpired.
    await env.api.buildTx('reclaim', 5_000_000n)
    await assertReviewExpired(() => env.api.reclaim('all'))
    await env.api.buildTx('reclaim', { lovelace: 'all' })
    await assertReviewExpired(() => env.api.reclaim(5_000_000n))
    expect(env.counts().signCalls).toBe(0)

    // Review withdraw vs close (both directions) -> ReviewExpired.
    await env.api.buildTx('withdraw')
    await assertReviewExpired(() => env.api.close())
    await env.api.buildTx('close')
    await assertReviewExpired(() => env.api.withdraw())
    expect(env.counts().signCalls).toBe(0)

    // Review withdraw at 8 ADA -> invalidate cache and bump rewards to 50 ADA -> withdraw throws ReviewExpired.
    await env.api.buildTx('withdraw')
    env.api.invalidateCache?.()
    env.accountInfos.set(expected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '50000000',
      withdrawals: '0',
    })
    await assertReviewExpired(() => env.api.withdraw())
    expect(env.counts().signCalls).toBe(0)

    // (b) Failed submit clears the prepared slot; retrying without a fresh buildTx throws ReviewExpired.
    let failFirstSubmit = true
    const failEnv = await setupFakeChain({
      submitError: () => {
        if (!failFirstSubmit) return null
        failFirstSubmit = false
        return new Error('submit failed', { cause: new Error('OutsideValidityIntervalUTxO') })
      },
    })
    await failEnv.api.connect('lace')
    await failEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    await expect(failEnv.api.open('core', POOL_A)).rejects.toThrow(/OutsideValidityIntervalUTxO/)
    expect(failEnv.counts().signCalls).toBe(1)
    await assertReviewExpired(() => failEnv.api.open('core', POOL_A))
    expect(failEnv.counts().signCalls).toBe(1)

    // (c) Second buildTx still in flight drops the previous prepared slot; action throws ReviewExpired.
    let gateSecondBuild = false
    let releaseSecondBuild: (() => void) | null = null
    const flightEnv = await setupFakeChain({
      onAccountGet: async () => {
        if (gateSecondBuild) {
          gateSecondBuild = false
          await new Promise<void>((resolve) => {
            releaseSecondBuild = resolve
          })
        }
      },
    })
    const flightSession = await flightEnv.api.connect('lace')
    const flightExpected = deriveAccount(
      {
        ownerKeyHash: flightEnv.ownerPkh,
        settingsPolicy: flightEnv.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: DEPLOYMENT.treasury,
      },
      0,
    )
    flightEnv.accountInfos.set(flightExpected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '8000000',
      withdrawals: '0',
    })
    await flightEnv.api.getAccount(flightSession)
    await flightEnv.api.buildTx('withdraw')
    flightEnv.accountInfos.set(flightExpected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '50000000',
      withdrawals: '0',
    })
    gateSecondBuild = true
    const inFlightBuild = flightEnv.api.buildTx('withdraw')
    while (!releaseSecondBuild) await new Promise<void>((r) => setTimeout(r, 1))
    await assertReviewExpired(() => flightEnv.api.withdraw())
    expect(flightEnv.counts().signCalls).toBe(0)
    ;(releaseSecondBuild as () => void)()
    await inFlightBuild
    await flightEnv.api.withdraw()
    expect(flightEnv.counts().signCalls).toBe(1)
    const signedCore = cst.Transaction.fromCbor(cst.HexBlob(flightEnv.submittedTxs[0]!)).toCore()
    expect(signedCore.body.withdrawals![0]!.quantity).toBe(50_000_000n)

    // (d) Racing builds: older slow build resolving after a newer build must NOT overwrite the newer prepared tx.
    let gateSlowBuild = false
    let releaseSlowBuild: (() => void) | null = null
    const raceEnv = await setupFakeChain({
      onWalletUtxos: async () => {
        if (gateSlowBuild) {
          gateSlowBuild = false
          await new Promise<void>((resolve) => {
            releaseSlowBuild = resolve
          })
        }
      },
    })
    const raceSession = await raceEnv.api.connect('lace')
    const raceExpected = deriveAccount(
      {
        ownerKeyHash: raceEnv.ownerPkh,
        settingsPolicy: raceEnv.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: DEPLOYMENT.treasury,
      },
      0,
    )
    raceEnv.accountInfos.set(raceExpected.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '0',
      withdrawals: '0',
    })
    await raceEnv.api.getAccount(raceSession)

    gateSlowBuild = true
    const slow10 = raceEnv.api.buildTx('deposit', 10_000_000n)
    while (!releaseSlowBuild) await new Promise<void>((r) => setTimeout(r, 1))
    await raceEnv.api.buildTx('deposit', 20_000_000n)
    ;(releaseSlowBuild as () => void)()
    await slow10

    // The 10 ADA slow build must not have overwritten the 20 ADA prepared tx.
    await assertReviewExpired(() => raceEnv.api.deposit(10_000_000n))
    expect(raceEnv.counts().signCalls).toBe(0)
    await raceEnv.api.deposit(20_000_000n)
    expect(raceEnv.counts().signCalls).toBe(1)
    const raceDepCore = cst.Transaction.fromCbor(cst.HexBlob(raceEnv.submittedTxs[0]!)).toCore()
    const raceDepAmount = raceDepCore.body.outputs
      .filter((o) => o.address === raceExpected.baseAddress)
      .reduce((sum, o) => sum + o.value.coins, 0n)
    expect(raceDepAmount).toBe(20_000_000n)
  })

  it('classifies Conway-era ledger rejections without over-matching transient errors', () => {
    const rejections: unknown[] = [
      new Error('ScriptsNotPaidUTxO'),
      new Error('MaxTxSizeUTxO (17000 > 16384)'),
      new Error('ExUnitsTooBigUTxO'),
      new Error('WrongNetwork Mainnet'),
      new Error('WrongNetworkWithdrawal'),
      new Error('WrongNetworkInTxBody'),
      new Error('DeserialiseFailure 0 "expected list"'),
      new Error('FeeTooSmallUTxO (Coin 180000) (Coin 160000)'),
      new Error('OutsideValidityIntervalUTxO'),
      new Error('ValueNotConservedUTxO'),
      new Error('ScriptWitnessNotValidatingUTXOW'),
      new Error('MissingVKeyWitnessesUTXOW'),
      new Error('StakeKeyNotRegisteredDELEG'),
      new Error('StakePoolCostTooLowPOOL'),
      new Error('WithdrawalsNotInRewardsCERTS'),
      new Error('ConwayDRepNotRegistered'),
      new Error('ConwayCommitteeIsUnknown'),
      new Error('GovActionsDoNotExist'),
      new Error('VotingOnExpiredGovAction'),
      new Error('ConwayUtxowFailure (InvalidWitnessesUTXOW [])'),
      new Error('ApplyTxError [ConwayUtxoFailure ...]'),
      { code: 1, info: 'ScriptsNotPaidUTxO' },
      // Structured provider/axios object shapes (each with `message` so JSON fallback does not mask them).
      { message: 'Request failed', response: { data: 'FeeTooSmallUTxO' } },
      { message: 'Request failed', response: { data: { message: 'OutsideValidityIntervalUTxO' } } },
      { message: 'Request failed', data: 'ValueNotConservedUTxO' },
      { message: 'Request failed', data: { message: 'MissingRequiredSigners' } },
    ]
    for (const r of rejections) {
      expect(isRecognisedLedgerRejection(r), JSON.stringify(r)).toBe(true)
    }

    const transient: unknown[] = [
      new Error('504 Gateway Time-out'),
      new Error('<html><head><title>504 Gateway Time-out</title></head></html>'),
      new Error('HTTP 503 Service Unavailable'),
      new Error('502 Bad Gateway'),
      new Error('429 Too Many Requests'),
      new Error('Mempool is full'),
      new Error('ConwayMempoolFailure "Mempool is full"'),
      new Error('Could not reach the MEMPOOL service'),
      new Error('MEMPOOL'),
      new Error('MEMPOOL rejected request'),
      new Error('TXPOOL unavailable'),
      new Error('ERR_NETWORK'),
      new TypeError('Failed to fetch'),
      new Error('Network.Socket.connect: <socket: 11>: does not exist'),
      new Error('Provider submit timed out after 15000ms'),
      new Error('Transaction failed'),
      new Error('Unknown error'),
      { code: 1, info: 'Refused' },
      { code: 2, info: 'Failure' },
      { code: 2, info: 'Failed to fetch' },
      { status: 503, data: 'BadInputsUTxO' },
      { response: { status: 503, data: 'ValueNotConservedUTxO' } },
      { message: 'submit failed', cause: { status: 503, data: 'BadInputsUTxO' } },
      {},
    ]
    for (const t of transient) {
      expect(isRecognisedLedgerRejection(t), JSON.stringify(t)).toBe(false)
    }

    // Status fields pushed into collectErrorTexts must stay visible to timeout/transient checks.
    expect(isTimeoutError({ status: 504, data: 'error' })).toBe(true)
    expect(isTimeoutError({ status_code: 504, data: 'error' })).toBe(true)
    expect(isTimeoutError({ response: { status: 504, data: 'error' } })).toBe(true)
  })

  it('submits through the wallet first and enforces the three-outcome rule after signing', async () => {
    const expectUnknown = async (fn: () => Promise<unknown>) => {
      let caught: unknown
      try {
        await fn()
      } catch (e) {
        caught = e
      }
      expect(isSubmitUncertain(caught)).toBe(true)
      const err = caught as Error & { txHash: string }
      expect(err.name).toBe(SUBMIT_UNCERTAIN)
      expect(err.txHash).toMatch(/^[0-9a-f]{64}$/)
      expect(err.message).not.toMatch(/nothing was sent/i)
      expect(err.message).not.toMatch(/not affected/i)
      return err
    }

    // 1. Wallet submit succeeds -> provider.submitTx never called, single signature, pending record stored.
    const walletOk = await setupFakeChain({})
    await walletOk.api.connect('lace')
    await walletOk.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const res1 = await walletOk.api.open('core', POOL_A)
    expect(res1.txHash).toHaveLength(64)
    expect(walletOk.counts().signCalls).toBe(1)
    expect(walletOk.walletSubmitCalls).toHaveLength(1)
    expect(walletOk.providerSubmitCalls).toHaveLength(0)
    expect(await walletOk.api.getPendingTx()).toMatchObject({ kind: 'open', txHash: res1.txHash })

    // 2. Wallet submit fails with network error -> provider gets byte-identical CBOR with 1 total signature.
    const fallbackEnv = await setupFakeChain({
      walletSubmit: async () => {
        throw new TypeError('Failed to fetch')
      },
    })
    await fallbackEnv.api.connect('lace')
    await fallbackEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const res2 = await fallbackEnv.api.open('core', POOL_A)
    expect(res2.txHash).toHaveLength(64)
    expect(fallbackEnv.counts().signCalls).toBe(1)
    expect(fallbackEnv.walletSubmitCalls).toHaveLength(1)
    expect(fallbackEnv.providerSubmitCalls).toHaveLength(1)
    expect(fallbackEnv.providerSubmitCalls[0]).toBe(fallbackEnv.walletSubmitCalls[0])
    expect(await fallbackEnv.api.getPendingTx()).toMatchObject({ kind: 'open', txHash: res2.txHash })

    // 2b. Wallet without submitTx -> provider succeeds (Submitted); provider 503 -> Unknown + pending stored;
    //     provider ledger rejection -> Rejected + no pending stored.
    const noSubmitEnv = await setupFakeChain({ omitWalletSubmit: true })
    await noSubmitEnv.api.connect('lace')
    await noSubmitEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const res2b = await noSubmitEnv.api.open('core', POOL_A)
    expect(res2b.txHash).toHaveLength(64)
    expect(noSubmitEnv.counts().signCalls).toBe(1)
    expect(noSubmitEnv.providerSubmitCalls).toHaveLength(1)

    const noSubmit503 = await setupFakeChain({
      omitWalletSubmit: true,
      providerSubmit: async () => {
        throw new Error('HTTP 503 Service Unavailable')
      },
    })
    await noSubmit503.api.connect('lace')
    await noSubmit503.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errNoSubmit503 = await expectUnknown(() => noSubmit503.api.open('core', POOL_A))
    expect(await noSubmit503.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: errNoSubmit503.txHash,
      uncertain: true,
    })

    const noSubmitRej = await setupFakeChain({
      omitWalletSubmit: true,
      providerSubmit: async () => {
        throw new Error('ScriptsNotPaidUTxO')
      },
    })
    await noSubmitRej.api.connect('lace')
    await noSubmitRej.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    await expect(noSubmitRej.api.open('core', POOL_A)).rejects.toThrow('Transaction rejected: ScriptsNotPaidUTxO')
    expect(await noSubmitRej.api.getPendingTx()).toBeNull()

    // 3. Recognised ledger rejection from wallet is NOT retried through provider and stores no pending record.
    for (const rejection of [
      new Error('OutsideValidityIntervalUTxO (slot expired)'),
      { code: 1, info: 'OutsideValidityIntervalUTxO (slot expired)' },
      { code: 1, info: 'WrongNetwork' },
    ]) {
      const ledgerRejEnv = await setupFakeChain({
        walletSubmit: async () => {
          throw rejection
        },
      })
      await ledgerRejEnv.api.connect('lace')
      await ledgerRejEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
      let rejErr: unknown
      try {
        await ledgerRejEnv.api.open('core', POOL_A)
      } catch (e) {
        rejErr = e
      }
      expect((rejErr as Error).message).toMatch(/^Transaction rejected: /)
      expect((rejErr as Error).message).not.toContain('{')
      expect(ledgerRejEnv.counts().signCalls).toBe(1)
      expect(ledgerRejEnv.walletSubmitCalls).toHaveLength(1)
      expect(ledgerRejEnv.providerSubmitCalls).toHaveLength(0)
      expect(await ledgerRejEnv.api.getPendingTx()).toBeNull()
    }

    // 4. Both wallet and provider fail (non-ledger) -> Unknown (never "Nothing was sent"), pending stored, 1 signature.
    const bothFailEnv = await setupFakeChain({
      walletSubmit: async () => {
        throw new Error('Network.Socket.connect: <socket: 11>: does not exist')
      },
      providerSubmit: async () => {
        throw new Error('HTTP 503 Service Unavailable')
      },
    })
    await bothFailEnv.api.connect('lace')
    await bothFailEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errBoth = await expectUnknown(() => bothFailEnv.api.open('core', POOL_A))
    expect(bothFailEnv.counts().signCalls).toBe(1)
    expect(bothFailEnv.walletSubmitCalls).toHaveLength(1)
    expect(bothFailEnv.providerSubmitCalls).toHaveLength(1)
    expect(bothFailEnv.providerSubmitCalls[0]).toBe(bothFailEnv.walletSubmitCalls[0])
    expect(await bothFailEnv.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: errBoth.txHash,
      uncertain: true,
    })

    // 4a. Reviewer Case A: wallet throws { code: 2, info: 'Failed to fetch' } after possibly sending;
    //     provider answers inputs-spent / already-included -> Unknown (never "Nothing was sent"), pending stored.
    const caseA = await setupFakeChain({
      walletSubmit: async () => {
        throw { code: 2, info: 'Failed to fetch' }
      },
      providerSubmit: async () => {
        throw new Error('All inputs are spent. Transaction has probably already been included in the ledger.')
      },
    })
    await caseA.api.connect('lace')
    await caseA.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errA = await expectUnknown(() => caseA.api.open('core', POOL_A))
    expect(caseA.counts().signCalls).toBe(1)
    expect(await caseA.api.getPendingTx()).toMatchObject({ kind: 'open', txHash: errA.txHash, uncertain: true })

    // 4b. Reviewer Case B (wallet Failed to fetch + provider 504 Gateway Time-out) & Case B2 (wallet 504 + provider BadInputsUTxO).
    for (const [wErr, pErr] of [
      [new TypeError('Failed to fetch'), new Error('504 Gateway Time-out')],
      [new Error('504 Gateway Time-out'), new Error('BadInputsUTxO')],
    ] as const) {
      const caseB = await setupFakeChain({
        walletSubmit: async () => {
          throw wErr
        },
        providerSubmit: async () => {
          throw pErr
        },
      })
      await caseB.api.connect('lace')
      await caseB.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
      const errB = await expectUnknown(() => caseB.api.open('core', POOL_A))
      expect(caseB.counts().signCalls).toBe(1)
      expect(await caseB.api.getPendingTx()).toMatchObject({ kind: 'open', txHash: errB.txHash, uncertain: true })
    }

    // 4c. Wallet non-timeout error followed by provider timeout -> Unknown, pending stored (kills S11).
    const provTimeout = await setupFakeChain({
      submitTimeoutMs: 40,
      walletSubmit: async () => {
        throw new Error('socket closed')
      },
      providerSubmit: () => new Promise<string>(() => {}),
    })
    await provTimeout.api.connect('lace')
    await provTimeout.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errProvTimeout = await expectUnknown(() => provTimeout.api.open('core', POOL_A))
    expect(provTimeout.counts().signCalls).toBe(1)
    expect(await provTimeout.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: errProvTimeout.txHash,
      uncertain: true,
    })

    // 4d. Wallet non-timeout error followed by a clear non-inputs-spent ledger rejection on provider -> Rejected.
    const provRej = await setupFakeChain({
      walletSubmit: async () => {
        throw new TypeError('Failed to fetch')
      },
      providerSubmit: async () => {
        throw new Error('FeeTooSmallUTxO (Coin 190000) (Coin 170000)')
      },
    })
    await provRej.api.connect('lace')
    await provRej.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    await expect(provRej.api.open('core', POOL_A)).rejects.toThrow(/Transaction rejected: FeeTooSmallUTxO/)
    expect(await provRej.api.getPendingTx()).toBeNull()

    // 4e. Provider ledger rejection AFTER a wallet timeout MUST stay Unknown (kills N3).
    const provRejAfterTimeout = await setupFakeChain({
      submitTimeoutMs: 40,
      walletSubmit: () => new Promise<string>(() => {}),
      providerSubmit: async () => {
        throw new Error('FeeTooSmallUTxO (Coin 190000) (Coin 170000)')
      },
    })
    await provRejAfterTimeout.api.connect('lace')
    await provRejAfterTimeout.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errAfterTo = await expectUnknown(() => provRejAfterTimeout.api.open('core', POOL_A))
    expect(provRejAfterTimeout.counts().signCalls).toBe(1)
    expect(await provRejAfterTimeout.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: errAfterTo.txHash,
      uncertain: true,
    })

    // 4f. Blockfrost-style ledger rejections (MeshJS JSON string, Error(JSON), plain object) unwrap to plain message text.
    const bfErrors: unknown[] = [
      JSON.stringify({
        data: { status_code: 400, error: 'Bad Request', message: 'FeeTooSmallUTxO (Coin 180000) (Coin 160000)' },
        headers: {},
        status: 400,
      }),
      new Error(JSON.stringify({ status_code: 400, error: 'Bad Request', message: 'ScriptsNotPaidUTxO' })),
      { status_code: 400, error: 'Bad Request', message: 'MaxTxSizeUTxO (17000 > 16384)' },
      { response: { data: { status_code: 400, error: 'Bad Request', message: 'WrongNetwork Mainnet' } } },
    ]
    for (const bfErr of bfErrors) {
      const bfEnv = await setupFakeChain({
        omitWalletSubmit: true,
        providerSubmit: async () => {
          throw bfErr
        },
      })
      await bfEnv.api.connect('lace')
      await bfEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
      let caughtBf: unknown
      try {
        await bfEnv.api.open('core', POOL_A)
      } catch (e) {
        caughtBf = e
      }
      const msg = (caughtBf as Error).message
      expect(msg).toMatch(/^Transaction rejected: (FeeTooSmallUTxO|ScriptsNotPaidUTxO|MaxTxSizeUTxO|WrongNetwork)/)
      expect(msg).not.toContain('{')
      expect(msg).not.toContain('status_code')
      expect(await bfEnv.api.getPendingTx()).toBeNull()
    }

    // 4g. Reviewer Round-2 Finding 1: second Confirm after an Unknown whose tx landed in between ->
    //     wallet answers "All inputs are spent"; lookup finds txHash on chain -> returns Submitted (no "nothing was sent").
    let attemptNum = 0
    const retryLandedEnv = await setupFakeChain({
      submitTimeoutMs: 40,
      confirmTimeoutMs: 20,
      walletSubmit: async () => {
        attemptNum++
        if (attemptNum === 1) return new Promise<string>(() => {})
        throw { code: 2, info: 'All inputs are spent. Transaction has probably already been included' }
      },
      providerSubmit: () => new Promise<string>(() => {}),
    })
    await retryLandedEnv.api.connect('lace')
    await retryLandedEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const firstUnknown = await expectUnknown(() => retryLandedEnv.api.open('core', POOL_A))
    const hashH = firstUnknown.txHash
    // Wait runs out and clears stored pending; last lookup says not found.
    await expect(retryLandedEnv.api.awaitConfirmation(hashH)).rejects.toThrow(/Timed out waiting/)
    expect(await retryLandedEnv.api.getPendingTx()).toBeNull()
    expect(await retryLandedEnv.api.isTxConfirmed?.(hashH)).toBe(false)
    // Rebuild gives identical transaction; then H lands before the user clicks Confirm again.
    await retryLandedEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    retryLandedEnv.fetcher.addUTxOs([
      {
        input: { txHash: hashH, outputIndex: 0 },
        output: { address: retryLandedEnv.walletAddress, amount: [{ unit: 'lovelace', quantity: '35000000' }] },
      },
    ])
    // Second Confirm: wallet answers inputs-spent, lookup finds H -> resolves Submitted (not Rejected!).
    const secondRes = await retryLandedEnv.api.open('core', POOL_A)
    expect(secondRes.txHash).toBe(hashH)
    expect(retryLandedEnv.providerSubmitCalls).toHaveLength(1) // provider was NOT called on the 2nd attempt
    await retryLandedEnv.api.awaitConfirmation(hashH)

    // 4g2. Reviewer's PR #22 miss sequence: first attempt Unknown -> wait times out -> second Confirm
    //      gets inputs-spent AND the single lookup misses (lagging provider) -> stays Unknown and keeps
    //      tracking the hash instead of claiming rejection / "nothing was sent", then confirms when it lands.
    let missAttempt = 0
    const retryMissedEnv = await setupFakeChain({
      submitTimeoutMs: 30,
      confirmTimeoutMs: 15,
      walletSubmit: () => {
        missAttempt++
        if (missAttempt === 1) return new Promise<string>(() => {})
        throw { code: 2, info: 'All inputs are spent. Transaction has probably already been included' }
      },
      providerSubmit: () => new Promise<string>(() => {}),
    })
    await retryMissedEnv.api.connect('lace')
    await retryMissedEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const firstUncertain = await expectUnknown(() => retryMissedEnv.api.open('core', POOL_A))
    const hashM = firstUncertain.txHash
    await expect(retryMissedEnv.api.awaitConfirmation(hashM)).rejects.toThrow(/Timed out waiting/)
    expect(await retryMissedEnv.api.getPendingTx()).toBeNull()
    expect(await retryMissedEnv.api.isTxConfirmed?.(hashM)).toBe(false)
    // Rebuild gives identical hashM; provider still has not indexed hashM (lookup misses).
    await retryMissedEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const secondUncertain = await expectUnknown(() => retryMissedEnv.api.open('core', POOL_A))
    expect(secondUncertain.txHash).toBe(hashM)
    expect(retryMissedEnv.providerSubmitCalls).toHaveLength(1) // provider NOT called again
    expect(await retryMissedEnv.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: hashM,
      uncertain: true,
    })
    // A moment later hashM lands on chain -> lookup finds it, clears pending, and confirmation succeeds.
    retryMissedEnv.fetcher.addUTxOs([
      {
        input: { txHash: hashM, outputIndex: 0 },
        output: { address: retryMissedEnv.walletAddress, amount: [{ unit: 'lovelace', quantity: '35000000' }] },
      },
    ])
    expect(await retryMissedEnv.api.isTxConfirmed?.(hashM)).toBe(true)
    expect(await retryMissedEnv.api.getPendingTx()).toBeNull()
    await retryMissedEnv.api.awaitConfirmation(hashM)

    // 4h. Inputs-spent on Path 1 when H is NOT on chain and never uncertain ->
    //     not-accepted error without asserting "Nothing was sent" or naming "the provider",
    //     and clears the account cache.
    const spentElsewhere = await setupFakeChain({
      walletSubmit: async () => {
        throw { code: 2, info: 'All inputs are spent. Transaction has probably already been included' }
      },
    })
    const spentSession = await spentElsewhere.api.connect('lace')
    await spentElsewhere.api.getGroups()
    await spentElsewhere.api.getAccount(spentSession)
    const readsBeforeSpentReject = spentElsewhere.counts().accountStatusReads
    await spentElsewhere.api.getAccount(spentSession)
    expect(spentElsewhere.counts().accountStatusReads).toBe(readsBeforeSpentReject) // cache hit before reject
    await spentElsewhere.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    let spentErr: unknown
    try {
      await spentElsewhere.api.open('core', POOL_A)
    } catch (e) {
      spentErr = e
    }
    expect((spentErr as Error).message).toBe(FUNDS_CHANGED_MESSAGE)
    expect((spentErr as Error).message).not.toMatch(/provider/i)
    expect((spentErr as Error).message).not.toMatch(/nothing was sent/i)
    expect((spentErr as Error).message).toMatch(/inputs were already spent/i)
    expect((spentErr as Error).message).toMatch(/recent activity/i)
    expect(spentElsewhere.providerSubmitCalls).toHaveLength(0)
    expect(await spentElsewhere.api.getPendingTx()).toBeNull()
    // Account cache must have been cleared on the inputs-spent rejection (kills H10).
    await spentElsewhere.api.getAccount(spentSession)
    expect(spentElsewhere.counts().accountStatusReads).toBeGreaterThan(readsBeforeSpentReject)
    expect(spentElsewhere.counts().poolFetches).toBe(1)

    // Same on Path 2 when wallet omits submitTx:
    // (a) found -> Submitted and clears account cache (kills H7);
    const noWalletSpentFound = await setupFakeChain({
      omitWalletSubmit: true,
      providerSubmit: async (txHex) => {
        const h = cst.Transaction.fromCbor(cst.HexBlob(txHex)).getId()
        noWalletSpentFound.fetcher.addUTxOs([
          {
            input: { txHash: h, outputIndex: 0 },
            output: { address: noWalletSpentFound.walletAddress, amount: [{ unit: 'lovelace', quantity: '35000000' }] },
          },
        ])
        throw new Error('BadInputsUTxO')
      },
    })
    const foundSession = await noWalletSpentFound.api.connect('lace')
    await noWalletSpentFound.api.getGroups()
    await noWalletSpentFound.api.getAccount(foundSession)
    const readsBeforeFound = noWalletSpentFound.counts().accountStatusReads
    await noWalletSpentFound.api.getAccount(foundSession)
    expect(noWalletSpentFound.counts().accountStatusReads).toBe(readsBeforeFound) // cache hit before submit
    await noWalletSpentFound.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const noWalletFoundRes = await noWalletSpentFound.api.open('core', POOL_A)
    expect(noWalletFoundRes.txHash).toHaveLength(64)
    // Account cache must have been cleared in the found branch of handleInputsSpent (kills H7).
    await noWalletSpentFound.api.getAccount(foundSession)
    expect(noWalletSpentFound.counts().accountStatusReads).toBeGreaterThan(readsBeforeFound)
    expect(noWalletSpentFound.counts().poolFetches).toBe(1)

    // (b) not found and never uncertain -> FUNDS_CHANGED_MESSAGE (not Unknown; kills H11).
    const noWalletSpentMissed = await setupFakeChain({
      omitWalletSubmit: true,
      providerSubmit: async () => {
        throw new Error('BadInputsUTxO')
      },
    })
    await noWalletSpentMissed.api.connect('lace')
    await noWalletSpentMissed.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    await expect(noWalletSpentMissed.api.open('core', POOL_A)).rejects.toThrow(FUNDS_CHANGED_MESSAGE)
    expect(await noWalletSpentMissed.api.getPendingTx()).toBeNull()

    // 5. Hash mismatch and non-64-hex returns -> Unknown waiting on the signed tx's hash (not trusted, not rejected as "nothing sent").
    const mismatchWallet = await setupFakeChain({
      walletSubmit: async () => '00'.repeat(32),
    })
    await mismatchWallet.api.connect('lace')
    await mismatchWallet.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errMismatchW = await expectUnknown(() => mismatchWallet.api.open('core', POOL_A))
    expect(errMismatchW.message).toMatch(/does not match the signed transaction/)
    expect(errMismatchW.txHash).not.toBe('00'.repeat(32))
    expect(mismatchWallet.providerSubmitCalls).toHaveLength(0)
    expect(await mismatchWallet.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: errMismatchW.txHash,
      uncertain: true,
    })

    const mismatchProvider = await setupFakeChain({
      walletSubmit: async () => {
        throw new TypeError('Failed to fetch')
      },
      providerSubmit: async () => 'ff'.repeat(32),
    })
    await mismatchProvider.api.connect('lace')
    await mismatchProvider.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errMismatchP = await expectUnknown(() => mismatchProvider.api.open('core', POOL_A))
    expect(errMismatchP.message).toMatch(/does not match the signed transaction/)
    expect(errMismatchP.txHash).not.toBe('ff'.repeat(32))

    // Non-64-hex wallet return (undefined, '', 'ok') -> do not trust or compare; wait on signed txHash as Unknown.
    for (const weirdReturn of [undefined, '', 'ok', 123] as unknown[]) {
      const weirdEnv = await setupFakeChain({
        walletSubmit: async () => weirdReturn as string,
      })
      await weirdEnv.api.connect('lace')
      await weirdEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
      const errWeird = await expectUnknown(() => weirdEnv.api.open('core', POOL_A))
      expect(errWeird.message).not.toMatch(/does not match/)
      expect(weirdEnv.providerSubmitCalls).toHaveLength(0)
      expect(await weirdEnv.api.getPendingTx()).toMatchObject({
        kind: 'open',
        txHash: errWeird.txHash,
        uncertain: true,
      })
    }

    // 6. Timed-out-but-landed: wallet times out, provider fails, hash lookup finds tx on chain -> succeeds with txHash.
    const landedEnv = await setupFakeChain({
      submitTimeoutMs: 40,
      walletSubmit: async (txHex) => {
        const landedHash = cst.Transaction.fromCbor(cst.HexBlob(txHex)).getId()
        landedEnv.fetcher.addUTxOs([
          {
            input: { txHash: landedHash, outputIndex: 0 },
            output: { address: landedEnv.walletAddress, amount: [{ unit: 'lovelace', quantity: '35000000' }] },
          },
        ])
        return new Promise<string>(() => {})
      },
      providerSubmit: async () => {
        throw new Error('BadInputsUTxO (already spent)')
      },
    })
    await landedEnv.api.connect('lace')
    await landedEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const landedRes = await landedEnv.api.open('core', POOL_A)
    expect(landedRes.txHash).toHaveLength(64)
    expect(landedEnv.counts().signCalls).toBe(1)

    // 7. Timed-out-and-not-seen: stores pending, isTxConfirmed returns false until landed, awaitConfirmation clears pending on timeout.
    const uncertainEnv = await setupFakeChain({
      submitTimeoutMs: 40,
      walletSubmit: () => new Promise<string>(() => {}),
      providerSubmit: () => new Promise<string>(() => {}),
    })
    await uncertainEnv.api.connect('lace')
    await uncertainEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    const errUncertain = await expectUnknown(() => uncertainEnv.api.open('core', POOL_A))
    expect(await uncertainEnv.api.getPendingTx()).toMatchObject({
      kind: 'open',
      txHash: errUncertain.txHash,
      uncertain: true,
    })
    expect(await uncertainEnv.api.isTxConfirmed?.(errUncertain.txHash)).toBe(false)
    // Add the UTxO later -> isTxConfirmed finds it and marks it confirmed.
    uncertainEnv.fetcher.addUTxOs([
      {
        input: { txHash: errUncertain.txHash, outputIndex: 0 },
        output: { address: uncertainEnv.walletAddress, amount: [{ unit: 'lovelace', quantity: '35000000' }] },
      },
    ])
    expect(await uncertainEnv.api.isTxConfirmed?.(errUncertain.txHash)).toBe(true)
    expect(await uncertainEnv.api.getPendingTx()).toBeNull()
  })

  it('prevents an in-flight read from writing stale data into the cache after invalidation', async () => {
    let releaseFirstRead: (() => void) | null = null
    let gatedOnce = false
    const env = await setupFakeChain({
      onAccountGet: async () => {
        if (!gatedOnce) {
          gatedOnce = true
          await new Promise<void>((resolve) => {
            releaseFirstRead = resolve
          })
        }
      },
    })
    const session = await env.api.connect('lace')
    const derived = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    env.accountInfos.set(derived.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000000',
      rewards: '5000000',
      withdrawals: '0',
    })

    const staleRead = env.api.getAccount(session)
    // Wait a tick for the in-flight read to hit our gate.
    while (!releaseFirstRead) await new Promise<void>((r) => setTimeout(r, 1))

    // Invalidate cache while `staleRead` is still in flight, and advance on-chain state to 0 rewards.
    env.api.invalidateCache?.()
    env.accountInfos.set(derived.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000000',
      rewards: '0',
      withdrawals: '0',
    })

    // Resolve the stale in-flight read; its result must NOT poison the cache.
    ;(releaseFirstRead as () => void)()
    const staleResult = await staleRead
    expect(staleResult?.rewardsLovelace).toBe(5_000_000n)

    const freshResult = await env.api.getAccount(session)
    expect(freshResult?.rewardsLovelace).toBe(0n)
  })

  it('shows the real pool id with "not in this group" and no fabricated metrics when delegated outside the group', async () => {
    const outsidePool = serializePoolId('dd'.repeat(28))
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    const derived = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    env.accountInfos.set(derived.rewardAddress, {
      active: true,
      poolId: outsidePool,
      balance: '10000000000',
      rewards: '0',
      withdrawals: '0',
    })

    const account = await env.api.getAccount(session)
    expect(account).not.toBeNull()
    expect(account!.pool.id).toBe(outsidePool)
    expect(account!.pool.outsideGroup).toBe(true)
    expect(account!.pool.ineligibleReason).toBe('not in this group')
    expect(account!.pool.history).toEqual([])
    expect(Number.isNaN(account!.pool.saturation)).toBe(true)
    expect(account!.pool.name).not.toMatch(/Devnet pool/i)

    // Also confirm mapPoolMetrics preserves exact optimizer scorePool annualised return on both preprod and preview.
    const sample = makePool({ id: POOL_A, recent: recent(0.0563) })
    const mapped = mapPoolMetrics(sample, 'preprod')
    expect(mapped.annualisedReturn).toBeCloseTo(scorePool(sample), 6)
    expect(annualisedReturn(mapped)).toBeCloseTo(0.0563, 6)
    const mappedPreview = mapPoolMetrics(sample, 'preview')
    expect(mappedPreview.annualisedReturn).toBeCloseTo(scorePool(sample), 6)
    expect(annualisedReturn(mappedPreview)).toBeCloseTo(0.0563, 6)
  })

  it('maps rewards-changed withdrawal and close rejections to a plain message and never misclassifies other kinds or errors', async () => {
    const ledgerErrors = [
      'ConwayIncompleteWithdrawals (fromList [(RewardAccount ...)])',
      'WithdrawalsNotInRewards (fromList [(RewardAccount ...)])',
      'StakeKeyHasNonZeroAccountBalanceDELEG (Coin 1234567)',
    ]

    for (const action of ['withdraw', 'close'] as const) {
      for (const msg of ledgerErrors) {
        let failOnce = true
        const env = await setupFakeChain({
          submitError: () => {
            if (!failOnce) return null
            failOnce = false
            return new Error('submit failed', { cause: new Error(msg) })
          },
        })
        const session = await env.api.connect('lace')
        const derived = deriveAccount(
          {
            ownerKeyHash: env.ownerPkh,
            settingsPolicy: env.settingsRef.policyId,
            settingsTokenName: SETTINGS_TOKEN_NAME,
            group: 'core',
            feeBps: DEPLOYMENT.feeBps,
            treasury: TREASURY,
          },
          0,
        )
        env.accountInfos.set(derived.rewardAddress, {
          active: true,
          poolId: POOL_A,
          balance: '10000000000',
          rewards: '8000000',
          withdrawals: '0',
        })
        await env.api.getAccount(session)
        await env.api.buildTx(action)

        let caught: unknown
        try {
          if (action === 'withdraw') await env.api.withdraw()
          else await env.api.close()
        } catch (e) {
          caught = e
        }
        expect(isEpochRewardChanged(caught)).toBe(true)
        expect((caught as Error).name).toBe(EPOCH_REWARD_CHANGED)
        expect((caught as Error).message).toBe(EPOCH_REWARD_CHANGED_MESSAGE)

        // Rewards updated; EPOCH_REWARD_CHANGED must have cleared the account cache so getAccount sees the new balance (kills S16).
        const readsAfterRejection = env.counts().accountStatusReads
        env.accountInfos.set(derived.rewardAddress, {
          active: true,
          poolId: POOL_A,
          balance: '10000000000',
          rewards: '25000000',
          withdrawals: '0',
        })
        const refreshed = await env.api.getAccount(session)
        expect(env.counts().accountStatusReads).toBeGreaterThan(readsAfterRejection)
        expect(refreshed?.rewardsLovelace).toBe(25_000_000n)

        const rebuilt = await env.api.buildTx(action)
        expect(rebuilt.withdrawnLovelace).toBe(25_000_000n)
        expect(rebuilt.vigilFeeLovelace).toBe(calculateFee(25_000_000n, DEPLOYMENT.feeBps))
        const res = action === 'withdraw' ? await env.api.withdraw() : await env.api.close()
        expect(res.txHash).toHaveLength(64)
      }
    }

    // Negative case 1: unrelated submit errors on withdraw or close must NOT map to EPOCH_REWARD_CHANGED.
    for (const action of ['withdraw', 'close'] as const) {
      const env = await setupFakeChain({
        submitError: new Error('submit failed', { cause: new Error('ValueNotConservedUTxO') }),
      })
      const session = await env.api.connect('lace')
      const derived = deriveAccount(
        {
          ownerKeyHash: env.ownerPkh,
          settingsPolicy: env.settingsRef.policyId,
          settingsTokenName: SETTINGS_TOKEN_NAME,
          group: 'core',
          feeBps: DEPLOYMENT.feeBps,
          treasury: TREASURY,
        },
        0,
      )
      env.accountInfos.set(derived.rewardAddress, {
        active: true,
        poolId: POOL_A,
        balance: '10000000000',
        rewards: '8000000',
        withdrawals: '0',
      })
      await env.api.getAccount(session)
      await env.api.buildTx(action)
      let caught: unknown
      try {
        if (action === 'withdraw') await env.api.withdraw()
        else await env.api.close()
      } catch (e) {
        caught = e
      }
      expect(isEpochRewardChanged(caught)).toBe(false)
      expect((caught as Error).message).toContain('Transaction rejected: ValueNotConservedUTxO')
    }

    // Negative case 2: epoch-reward error strings on non-withdraw/close actions (open, deposit, reclaim)
    // must NOT map to EPOCH_REWARD_CHANGED.
    const nonWdEnv = await setupFakeChain({
      submitError: new Error('submit failed', { cause: new Error('WithdrawalsNotInRewards (unexpected)') }),
    })
    const nonWdSession = await nonWdEnv.api.connect('lace')
    const nonWdDerived = deriveAccount(
      {
        ownerKeyHash: nonWdEnv.ownerPkh,
        settingsPolicy: nonWdEnv.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    nonWdEnv.accountInfos.set(nonWdDerived.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '10000000',
      rewards: '0',
      withdrawals: '0',
    })
    nonWdEnv.fetcher.addUTxOs([
      {
        input: { txHash: '49'.repeat(32), outputIndex: 0 },
        output: { address: nonWdDerived.baseAddress, amount: [{ unit: 'lovelace', quantity: '10000000' }] },
      },
    ])
    await nonWdEnv.api.getAccount(nonWdSession)

    const nonWdCalls: Array<() => Promise<unknown>> = [
      async () => {
        await nonWdEnv.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
        return nonWdEnv.api.open('core', POOL_A)
      },
      async () => {
        await nonWdEnv.api.buildTx('deposit', 5_000_000n)
        return nonWdEnv.api.deposit(5_000_000n)
      },
      async () => {
        await nonWdEnv.api.buildTx('reclaim', { lovelace: 'all' })
        return nonWdEnv.api.reclaim('all')
      },
    ]
    for (const run of nonWdCalls) {
      let caught: unknown
      try {
        await run()
      } catch (e) {
        caught = e
      }
      expect(isEpochRewardChanged(caught)).toBe(false)
      expect((caught as Error).message).toContain('Transaction rejected: WithdrawalsNotInRewards')
    }
  })

  it('maps CIP-30 wallet rejection to TX_REJECTED and surfaces ledger submit errors', async () => {
    const declined = await setupFakeChain({ declineSign: true })
    await declined.api.connect('lace')
    await declined.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    let caught: unknown
    try {
      await declined.api.open('core', POOL_A)
    } catch (e) {
      caught = e
    }
    expect(isTxRejected(caught)).toBe(true)
    expect((caught as Error).name).toBe(TX_REJECTED)

    const submitFailed = await setupFakeChain({
      submitError: new Error('submit failed', { cause: new Error('OutsideValidityIntervalUTxO') }),
    })
    await submitFailed.api.connect('lace')
    await submitFailed.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    await expect(submitFailed.api.open('core', POOL_A)).rejects.toThrow(
      /Transaction rejected: OutsideValidityIntervalUTxO/,
    )
  })

  it('flags wrong network when wallet network id does not match deployment.network', async () => {
    const wrongNet = await setupFakeChain({ walletNetworkId: 1 })
    const session = await wrongNet.api.connect('lace')
    expect(session.network).toBe('mainnet')
    expect(session.network).not.toBe(wrongNet.api.getSetupStatus().network)
  })

  it('deduplicates concurrent reads, caches for 60s, drops cache on invalidateCache, and bounds hung loads', async () => {
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')

    // Parallel load across all four API calls must fetch settings, block, and group pools once.
    await Promise.all([
      env.api.getDelegation(session),
      env.api.getGroups(),
      env.api.getAccount(session),
      env.api.getActivity(session),
    ])
    expect(env.counts()).toMatchObject({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })

    // Repeating within TTL hits cache with zero extra requests.
    await env.api.getGroups()
    await env.api.getAccount(session)
    expect(env.counts()).toMatchObject({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })

    // Explicit invalidation (Retry / provider change) forces a fresh fetch.
    env.api.invalidateCache?.()
    await env.api.getGroups()
    expect(env.counts()).toMatchObject({ poolFetches: 2, blockFetches: 2, settingsFetches: 2 })

    // A hung provider call ends at loadTimeoutMs rather than loading forever.
    const hungProvider = Object.assign(Object.create(env.provider), env.provider, {
      fetchLatestBlock: () => new Promise<never>(() => {}),
    })
    const hungApi = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => ({ kind: 'koios' }),
      createProvider: () => hungProvider,
      storage: makeMemoryStorage(),
      loadTimeoutMs: 40,
    })
    await expect(hungApi.getGroups()).rejects.toThrow(/Could not reach Koios provider/i)
  })

  it('maps first-try inputs-spent when unseen to FUNDS_CHANGED_MESSAGE (without "nothing was sent") and never flips a confirmed tx back to pending', async () => {
    const staleSubmit = await setupFakeChain({
      submitError: new Error(
        'ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"',
      ),
    })
    await staleSubmit.api.connect('lace')
    await staleSubmit.api.buildTx('open', { groupId: 'core', poolId: POOL_A })
    expect(FUNDS_CHANGED_MESSAGE).not.toMatch(/nothing was sent/i)
    await expect(staleSubmit.api.open('core', POOL_A)).rejects.toThrow(FUNDS_CHANGED_MESSAGE)

    // After confirmation, account cache is cleared so fresh account state is fetched without re-fetching all pool metrics,
    // and a stale storage read never flips a confirmed tx back to pending.
    const env = await setupFakeChain({})
    const session = await env.api.connect('lace')
    await env.api.getGroups()
    await env.api.getAccount(session)
    expect(env.counts()).toMatchObject({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })
    const readsAfterInitial = env.counts().accountStatusReads

    const txHash = 'fe'.repeat(32)
    env.fetcher.addUTxOs([
      {
        input: { txHash, outputIndex: 0 },
        output: { address: env.walletAddress, amount: [{ unit: 'lovelace', quantity: '10000000' }] },
      },
    ])
    env.storage.setItem('vigil.pending.v1', JSON.stringify({ kind: 'deposit', txHash }))
    await env.api.awaitConfirmation(txHash)
    // Account cache must have been cleared on confirmation (connected-wallet branch), while pool metrics stay cached.
    await env.api.getGroups()
    await env.api.getAccount(session)
    expect(env.counts().accountStatusReads).toBeGreaterThan(readsAfterInitial)
    expect(env.counts()).toMatchObject({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })

    // Also verify account cache is cleared on confirmation when no wallet is active (disconnected branch).
    const readsBeforeDisc = env.counts().accountStatusReads
    await env.api.getAccount(session)
    expect(env.counts().accountStatusReads).toBe(readsBeforeDisc) // cached before confirmation
    await env.api.disconnect()
    const txHash2 = 'fd'.repeat(32)
    env.fetcher.addUTxOs([
      {
        input: { txHash: txHash2, outputIndex: 0 },
        output: { address: env.walletAddress, amount: [{ unit: 'lovelace', quantity: '5000000' }] },
      },
    ])
    // Seed an acct:* read while disconnected (getDelegation) so we verify the disconnected branch clears acct:* cache.
    await env.api.getAccount(session)
    const readsBeforeConfirm2 = env.counts().accountStatusReads
    await env.api.awaitConfirmation(txHash2)
    await env.api.getAccount(session)
    expect(env.counts().accountStatusReads).toBeGreaterThan(readsBeforeConfirm2)
    expect(env.counts()).toMatchObject({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })

    // Simulate a stale storage/re-read containing the already-confirmed tx hash.
    env.storage.setItem('vigil.pending.v1', JSON.stringify({ kind: 'deposit', txHash }))
    expect(await env.api.getPendingTx()).toBeNull()
    // Calling awaitConfirmation again returns immediately without polling.
    await env.api.awaitConfirmation(txHash)
  })
})

describe('Demeter provider, redaction, 401/403 auth, and HTTP 429 rate-limit handling', () => {
  it('builds Demeter URLs from vigil-off-chain, stores config, and never exposes key in providerLabel', () => {
    const key = 'dmtr_blockfrost1_preprod_test_key_01'
    expect(isValidDemeterApiKey(key)).toBe(true)
    expect(demeterUrl('preprod', `  ${key}  `)).toBe(
      `https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`,
    )
    expect(validateDemeterKey('')).toMatch(/Enter a Demeter API key/)
    expect(validateDemeterKey('https://example.demeter.run')).toMatch(/Paste the API key from your Demeter port/)
    expect(validateDemeterKey('bad.key')).toMatch(/Paste the API key from your Demeter port/)
    expect(validateDemeterKey('-leading')).toMatch(/Paste the API key from your Demeter port/)
    expect(validateDemeterKey('trailing-')).toMatch(/Paste the API key from your Demeter port/)
    expect(validateDemeterKey('a'.repeat(64))).toMatch(/Paste the API key from your Demeter port/)
    expect(validateDemeterKey(`  ${key}  `)).toBeNull()

    const storage = makeMemoryStorage()
    saveStoredProvider({ kind: 'demeter', apiKey: key }, storage)
    expect(loadStoredProvider(storage)).toEqual({ kind: 'demeter', apiKey: key })
    expect(providerLabel({ kind: 'demeter', apiKey: key })).toBe('Demeter')
    expect(providerLabel({ kind: 'demeter', apiKey: key })).not.toContain(key)

    const chain = createChainProvider({ kind: 'demeter', apiKey: key }, 'preprod')
    const baseURL = (chain as unknown as { _axiosInstance?: { defaults?: { baseURL?: string } } })
      ._axiosInstance?.defaults?.baseURL
    expect(baseURL).toBe(demeterUrl('preprod', key))

    const meta = createBrowserMetadataSource({ kind: 'demeter', apiKey: key }, 'preprod')
    expect(meta).toEqual({ kind: 'blockfrost', url: demeterUrl('preprod', key) })
  })

  it('enforces env precedence: VITE_INDEXER_URL > VITE_DEMETER_API_KEY > VITE_BLOCKFROST_PROJECT_ID > VITE_BLOCKFROST_URL > VITE_KOIOS_*', () => {
    expect(
      loadEnvProvider({
        VITE_INDEXER_URL: 'http://localhost:8080/api/v1',
        VITE_DEMETER_API_KEY: 'dmtr_key',
        VITE_BLOCKFROST_PROJECT_ID: 'preprod123',
        VITE_BLOCKFROST_URL: 'https://bf.example',
        VITE_KOIOS_URL: 'https://koios.example/api/v1',
      }),
    ).toEqual({ kind: 'yaci', url: 'http://localhost:8080/api/v1' })

    expect(
      loadEnvProvider({
        VITE_DEMETER_API_KEY: '  dmtr_key  ',
        VITE_BLOCKFROST_PROJECT_ID: 'preprod123',
        VITE_BLOCKFROST_URL: 'https://bf.example',
        VITE_KOIOS_URL: 'https://koios.example/api/v1',
      }),
    ).toEqual({ kind: 'demeter', apiKey: 'dmtr_key' })

    expect(
      loadEnvProvider({
        VITE_BLOCKFROST_PROJECT_ID: 'preprod123',
        VITE_BLOCKFROST_URL: 'https://bf.example',
        VITE_KOIOS_URL: 'https://koios.example/api/v1',
      }),
    ).toEqual({ kind: 'blockfrost', projectId: 'preprod123' })

    expect(
      loadEnvProvider({
        VITE_BLOCKFROST_URL: 'https://bf.example',
        VITE_KOIOS_URL: 'https://koios.example/api/v1',
      }),
    ).toEqual({ kind: 'blockfrost-url', url: 'https://bf.example' })

    expect(
      loadEnvProvider({
        VITE_KOIOS_URL: 'https://koios.example/api/v1',
        VITE_KOIOS_TOKEN: 'tok',
      }),
    ).toEqual({ kind: 'koios', url: 'https://koios.example/api/v1', token: 'tok' })
  })

  it('redacts Demeter hostname keys and bare dmtr_ tokens across every error formatter', () => {
    const dmtrKey = 'dmtr_blockfrost1_secret999'
    const customKey = 'myhostsecret42'
    const fullUrl = demeterUrl('preprod', dmtrKey) + '/blocks/latest'
    const raw = `GET ${fullUrl} failed (token=${dmtrKey}) and https://${customKey}.cardano-mainnet.blockfrost-m1.demeter.run/api/v0/tx/submit`

    const redacted = redactSecrets(raw)
    expect(redacted).not.toContain(dmtrKey)
    expect(redacted).not.toContain(customKey)
    expect(redacted).toContain('https://[redacted].cardano-preprod.blockfrost-m1.demeter.run/api/v0/blocks/latest')
    expect(redacted).toContain('https://[redacted].cardano-mainnet.blockfrost-m1.demeter.run/api/v0/tx/submit')

    const errWithUrl = new Error(raw, { cause: { config: { baseURL: fullUrl }, message: raw } })
    const formatted = formatBrowserProviderError(errWithUrl, { kind: 'demeter', apiKey: dmtrKey }, 'preprod')
    expect(formatted.message).not.toContain(dmtrKey)
    expect(formatted.message).not.toContain(customKey)
    expect(formatted.cause).toBeUndefined()

    const detail = extractErrorDetail(errWithUrl)
    expect(detail).not.toContain(dmtrKey)
    expect(detail).not.toContain(customKey)

    expect(safeErrorMessage(errWithUrl)).not.toContain(dmtrKey)
    expect(safeErrorMessage(errWithUrl)).not.toContain(customKey)

    // AxiosError with an already-clean message and no cause still carries config.baseURL with the key;
    // formatBrowserProviderError must return a fresh Error so nothing reachable from it holds the key.
    const cleanMsgAxiosErr = Object.assign(new Error('Bad request'), {
      isAxiosError: true,
      config: { baseURL: demeterUrl('preprod', dmtrKey), url: '/blocks/latest' },
    })
    const safeOut = formatBrowserProviderError(cleanMsgAxiosErr, { kind: 'demeter', apiKey: dmtrKey }, 'preprod')
    expect(safeOut).not.toBe(cleanMsgAxiosErr)
    expect(safeOut.message).toBe('Bad request')
    expect(safeOut.cause).toBeUndefined()
    const collectReachableStrings = (root: unknown): string[] => {
      const seen = new Set<unknown>()
      const out: string[] = []
      const walk = (v: unknown) => {
        if (typeof v === 'string') {
          out.push(v)
          return
        }
        if (!v || (typeof v !== 'object' && typeof v !== 'function') || seen.has(v)) return
        seen.add(v)
        for (const k of [...Object.getOwnPropertyNames(v), ...Object.getOwnPropertySymbols(v)]) {
          walk((v as Record<PropertyKey, unknown>)[k])
        }
      }
      walk(root)
      return out
    }
    expect(collectReachableStrings(safeOut).join('\n')).not.toContain(dmtrKey)
  })

  it('does not mistake Mesh Yaci address transport failures for a verified empty balance', async () => {
    const provider = createChainProvider({ kind: 'yaci', url: 'https://yaci.example.invalid/api/v1' }, 'preprod')
    const axios = (provider as unknown as { _axiosInstance: { get: (url: string) => Promise<unknown> } })._axiosInstance
    axios.get = async () => { throw new Error('TimeoutError') }
    const address = 'addr_test1qqexample'
    await expect(fetchVerifiedAccountUtxos(provider, address)).rejects.toThrow('TimeoutError')
    axios.get = async () => ({ status: 200, data: [] })
    await expect(fetchVerifiedAccountUtxos(provider, address)).resolves.toEqual([])
    const missing = Object.assign(new Error('HTTP 404'), { response: { status: 404 } })
    axios.get = async () => { throw missing }
    await expect(readAddressLovelace(provider, address)).resolves.toBe(0n)
    axios.get = async (url) => {
      if (url.endsWith('?page=1')) return { status: 200, data: [{ amount: [{ unit: 'lovelace', quantity: '10' }] }] }
      throw missing
    }
    await expect(readAddressLovelace(provider, address)).rejects.toBe(missing)
  })

  it('rejects nonempty address responses Mesh cannot decode, and outputs missing lovelace', async () => {
    const address = 'addr_test1qqexample'
    const yaci = createChainProvider({ kind: 'yaci', url: 'https://yaci.example.invalid/api/v1' }, 'preprod')
    const koios = createChainProvider({ kind: 'koios' }, 'preprod')
    const bf = createChainProvider({ kind: 'blockfrost-url', url: 'https://bf.example.invalid' }, 'preprod')
    const http = (p: VigilProvider) => (p as unknown as { _axiosInstance: {
      get: (url: string) => Promise<unknown>; post: () => Promise<unknown>
    } })._axiosInstance
    http(yaci).get = async (url) => ({ status: 200, data: url.endsWith('?page=1') ? [{ amount: null }] : [] })
    http(koios).post = async () => ({ status: 200, data: [{ utxo_set: [{ value: '10', asset_list: null }] }] })
    http(bf).get = async (url) => {
      if (url.startsWith('scripts/')) throw new Error('Script lookup failed')
      const row = { reference_script_hash: 'aa'.repeat(28), amount: [{ unit: 'lovelace', quantity: '10' }] }
      return { status: 200, data: url.endsWith('?page=1') ? [row] : [] }
    }
    for (const provider of [yaci, koios, bf]) {
      await expect(readAddressLovelace(provider, address)).rejects.toThrow()
    }
    http(yaci).get = async (url) => ({ status: 200, data: url.endsWith('?page=1') ? [{ amount: [] }] : [] })
    await expect(readAddressLovelace(yaci, address)).rejects.toThrow(PROVIDER_TROUBLE_MESSAGE)
    http(koios).post = async () => ({ status: 200, data: [{ utxo_set: [] }] })
    await expect(readAddressLovelace(koios, address)).resolves.toBe(0n)
  })

  it('does not show zero or request faucet funds on a failed devnet wallet balance read', async () => {
    const config = { kind: 'yaci' as const, url: 'http://127.0.0.1/api/v1' }
    const provider = createChainProvider(config, 'preprod')
    const axios = (provider as unknown as { _axiosInstance: { get: (url: string) => Promise<unknown> } })._axiosInstance
    let topUps = 0
    const options = {
      config, provider, devnetServiceUrl: '/devnet-api',
      fetch: async () => { ++topUps; return new Response('', { status: 500 }) },
    }
    const timeout = async () => { throw new Error('TimeoutError') }
    axios.get = timeout
    await expect(createDevnetWallet(options)).rejects.toThrow('TimeoutError')
    const funded = async (url: string) => ({
      status: 200, data: url.endsWith('?page=1') ? [{ amount: [{ unit: 'lovelace', quantity: 50_000_000 }] }] : [],
    })
    axios.get = funded
    const { wallet } = await createDevnetWallet(options)
    axios.get = timeout
    await expect(wallet.getLovelace()).rejects.toThrow('TimeoutError')
    axios.get = async () => ({ status: 200, data: [] })
    await expect(wallet.getLovelace()).resolves.toBe('0')
    const pages: string[] = []
    axios.get = async (url) => { pages.push(url); return funded(url) }
    await expect(wallet.getLovelace()).resolves.toBe('50000000')
    expect(pages).toHaveLength(2) // The funded page and its terminal empty page, once each.
    expect(topUps).toBe(0)
  })

  it('maps Demeter 401 and 403 to the Demeter key message without leaking the key (including fetchAddressUTxOs)', async () => {
    const key = 'dmtr_blockfrost1_bad_secret_000'
    const cfg = { kind: 'demeter' as const, apiKey: key }

    // Empty-body 401 from MeshJS parseHttpError (exact Demeter Pingora shape).
    const mesh401 = JSON.stringify({ data: '', headers: { 'cache-control': 'private, no-store' }, status: 401 })
    const e401 = formatBrowserProviderError(mesh401, cfg, 'preprod')
    expect(e401.message).toBe(demeterAuthErrorMessage('preprod'))
    expect(e401.message).toBe('Demeter did not accept this key for preprod.')
    expect(e401.message).not.toContain(key)

    // 403 Forbidden on mainnet.
    const mesh403 = JSON.stringify({ data: { status_code: 403, error: 'Forbidden' }, headers: {}, status: 403 })
    const e403 = formatBrowserProviderError(mesh403, cfg, 'mainnet')
    expect(e403.message).toBe('Demeter did not accept this key for mainnet.')

    // HTTP 401 from pools.ts fetch wrapper.
    const pool401 = new Error(`Blockfrost /pools/pool1x failed with HTTP 401: ${demeterUrl('preprod', key)}`)
    const ePool = formatBrowserProviderError(pool401, cfg, 'preprod')
    expect(ePool.message).toBe('Demeter did not accept this key for preprod.')
    expect(ePool.message).not.toContain(key)

    // Non-Demeter 401 must not blame Demeter.
    const bf401 = formatBrowserProviderError(mesh401, { kind: 'blockfrost', projectId: 'preprod_x' }, 'preprod')
    expect(bf401.message).not.toContain('Demeter')

    // Real BlockfrostProvider.fetchAddressUTxOs must NOT swallow 401 into [].
    const provider = createChainProvider(cfg, 'preprod')
    const axiosInst = (
      provider as unknown as {
        _axiosInstance: {
          defaults: { adapter?: (config: Record<string, unknown>) => Promise<unknown> }
        }
      }
    )._axiosInstance
    axiosInst.defaults.adapter = async (config) => {
      throw Object.assign(new Error('Request failed with status code 401'), {
        isAxiosError: true,
        config,
        response: { status: 401, headers: {}, data: '' },
      })
    }
    let caught: unknown
    try {
      await provider.fetchAddressUTxOs('addr_test1qqexample', 'aa'.repeat(28))
    } catch (err) {
      caught = err
    }
    expect(caught).toBeDefined()
    expect(formatBrowserProviderError(caught, cfg, 'preprod').message).toBe(
      'Demeter did not accept this key for preprod.',
    )

    // 404 on address UTxOs must return [] for both Demeter and Blockfrost.
    for (const providerCfg of [cfg, { kind: 'blockfrost' as const, projectId: 'preprod_key_404' }]) {
      const p404 = createChainProvider(providerCfg, 'preprod')
      const ax404 = (
        p404 as unknown as {
          _axiosInstance: {
            defaults: { adapter?: (config: Record<string, unknown>) => Promise<unknown> }
          }
        }
      )._axiosInstance
      ax404.defaults.adapter = async (config) => {
        throw Object.assign(new Error('Request failed with status code 404'), {
          isAxiosError: true,
          config,
          response: { status: 404, headers: {}, data: { status_code: 404, error: 'Not Found' } },
        })
      }
      expect(await p404.fetchAddressUTxOs('addr_test1qqempty')).toEqual([])
    }

    // Two concurrent fetchAddressUTxOs calls for the same address returning 403 must BOTH reject (per-call tracking).
    const pConcurrent = createChainProvider(cfg, 'preprod')
    const axConc = (
      pConcurrent as unknown as {
        _axiosInstance: {
          defaults: { adapter?: (config: Record<string, unknown>) => Promise<unknown> }
        }
      }
    )._axiosInstance
    let inflight = 0
    let releaseBoth!: () => void
    const barrier = new Promise<void>((resolve) => {
      releaseBoth = resolve
    })
    axConc.defaults.adapter = async (config) => {
      inflight++
      if (inflight === 2) releaseBoth()
      await barrier
      throw Object.assign(new Error('Request failed with status code 403'), {
        isAxiosError: true,
        config,
        response: { status: 403, headers: {}, data: '' },
      })
    }
    const [r1, r2] = await Promise.allSettled([
      pConcurrent.fetchAddressUTxOs('addr_test1qqsame'),
      pConcurrent.fetchAddressUTxOs('addr_test1qqsame'),
    ])
    expect(r1.status).toBe('rejected')
    expect(r2.status).toBe('rejected')
    expect(formatBrowserProviderError((r1 as PromiseRejectedResult).reason, cfg, 'preprod').message).toBe(
      'Demeter did not accept this key for preprod.',
    )
    expect(formatBrowserProviderError((r2 as PromiseRejectedResult).reason, cfg, 'preprod').message).toBe(
      'Demeter did not accept this key for preprod.',
    )

    // 429 on fetchAddressUTxOs retries 3 times then throws (not []).
    const utxo429Sleeps: number[] = []
    let utxo429Calls = 0
    const p429 = createChainProvider(cfg, 'preprod', undefined, {
      sleep: async (ms) => {
        utxo429Sleeps.push(ms)
      },
    })
    const ax429 = (
      p429 as unknown as {
        _axiosInstance: {
          defaults: { adapter?: (config: Record<string, unknown>) => Promise<unknown> }
        }
      }
    )._axiosInstance
    ax429.defaults.adapter = async (config) => {
      utxo429Calls++
      throw Object.assign(new Error('Request failed with status code 429'), {
        isAxiosError: true,
        config,
        response: { status: 429, headers: {}, data: '' },
      })
    }
    await expect(p429.fetchAddressUTxOs('addr_test1qqratelimit')).rejects.toThrow(/429/)
    expect(utxo429Calls).toBe(4)
    expect(utxo429Sleeps).toEqual([1_000, 2_000, 4_000])
  })

  it('retries HTTP 429 on fetch reads with 1s/2s/4s backoff and 30s Retry-After cap, and separates read vs build rate-limit messages', async () => {
    const fixedNow = Date.UTC(2026, 11, 11, 1, 0, 0)
    expect(parseRetryAfterMs('3', fixedNow)).toBe(3_000)
    expect(parseRetryAfterMs('120', fixedNow)).toBe(30_000)
    expect(parseRetryAfterMs('Fri, 11 Dec 2026 01:00:05 GMT', fixedNow)).toBe(5_000)
    expect(parseRetryAfterMs('Fri, 11 Dec 2026 01:02:00 GMT', fixedNow)).toBe(30_000)
    expect(parseRetryAfterMs('invalid', fixedNow)).toBeNull()

    // Succeeds after 2 retries: honours Retry-After: 120 capped at 30s on first 429, falls back to 2s on second.
    const sleeps1: number[] = []
    let calls1 = 0
    const fetch1 = createRetryFetch(
      (async () => {
        calls1++
        if (calls1 === 1) return new Response('', { status: 429, headers: { 'Retry-After': '120' } })
        if (calls1 === 2) return new Response('', { status: 429 })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }) as typeof fetch,
      { sleep: async (ms) => { sleeps1.push(ms) }, now: () => fixedNow },
    )
    const res1 = await fetch1('https://example.test/api/v0/pools/pool1abc', { method: 'GET' })
    expect(res1.status).toBe(200)
    expect(calls1).toBe(3)
    expect(sleeps1).toEqual([30_000, 2_000])

    // Non-retryable POSTs (tx/submit, submittx) in createRetryFetch make exactly 1 request and 0 sleeps on 429.
    for (const submitUrl of ['https://example.test/api/v0/tx/submit', 'https://example.test/api/v1/submittx']) {
      const subSleeps: number[] = []
      let subCalls = 0
      const fetchSub = createRetryFetch(
        (async () => {
          subCalls++
          return new Response('Too Many Requests', { status: 429 })
        }) as typeof fetch,
        { sleep: async (ms) => { subSleeps.push(ms) } },
      )
      const r = await fetchSub(submitUrl, { method: 'POST', body: 'deadbeef' })
      expect(r.status).toBe(429)
      expect(subCalls).toBe(1)
      expect(subSleeps).toEqual([])
    }

    // Gives up after 3 retries (4 total calls) with [1000, 2000, 4000] backoff;
    // read errors use RATE_LIMIT_MESSAGE (without "Nothing was sent"), build errors use RATE_LIMIT_BUILD_MESSAGE.
    const sleeps2: number[] = []
    let calls2 = 0
    const poolSrc = createBrowserPoolSource(
      { kind: 'demeter', apiKey: 'dmtr_blockfrost1_ratelimit_test' },
      'preprod',
      (async () => {
        calls2++
        return new Response('Too Many Requests', { status: 429 })
      }) as typeof fetch,
      undefined,
      { sleep: async (ms) => { sleeps2.push(ms) } },
    )!
    let poolErr: unknown
    try {
      await poolSrc.fetchPools([POOL_A])
    } catch (err) {
      poolErr = err
    }
    expect(calls2).toBe(4)
    expect(sleeps2).toEqual([1_000, 2_000, 4_000])
    const readMsg = formatBrowserProviderError(
      poolErr,
      { kind: 'demeter', apiKey: 'dmtr_blockfrost1_ratelimit_test' },
      'preprod',
    ).message
    expect(readMsg).toBe(RATE_LIMIT_MESSAGE)
    expect(readMsg).not.toMatch(/nothing was sent/i)
    const buildMsg = formatBrowserProviderError(
      poolErr,
      { kind: 'demeter', apiKey: 'dmtr_blockfrost1_ratelimit_test' },
      'preprod',
      'build',
    ).message
    expect(buildMsg).toBe(RATE_LIMIT_BUILD_MESSAGE)
    expect(buildMsg).toMatch(/Nothing was sent\./)

    // Verify liveApi itself uses read wording on getGroups() and build wording on buildTx().
    const envRead = await setupFakeChain({})
    const failing429Provider = Object.assign(Object.create(envRead.provider), envRead.provider, {
      fetchLatestBlock: async () => {
        throw JSON.stringify({ data: '', headers: {}, status: 429 })
      },
    })
    const liveRead429 = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => ({ kind: 'demeter', apiKey: 'dmtr_blockfrost1_test429' }),
      createProvider: () => failing429Provider,
      storage: makeMemoryStorage(),
    })
    await expect(liveRead429.getGroups()).rejects.toThrow(RATE_LIMIT_MESSAGE)

    const envBuild = await setupFakeChain({})
    await envBuild.api.connect('lace')
    envBuild.provider.fetchProtocolParameters = async () => {
      throw JSON.stringify({ data: '', headers: {}, status: 429 })
    }
    await expect(envBuild.api.buildTx('open', { groupId: 'core', poolId: POOL_A })).rejects.toThrow(
      RATE_LIMIT_BUILD_MESSAGE,
    )
  })

  it('retries HTTP 429 on BlockfrostProvider reads and evaluateTx with 30s cap, and never retries submitTx across Demeter, Koios, and Yaci', async () => {
    const key = 'dmtr_blockfrost1_eval429_test'
    const cfg = { kind: 'demeter' as const, apiKey: key }
    const sleeps: number[] = []
    const provider = createChainProvider(cfg, 'preprod', undefined, {
      sleep: async (ms) => { sleeps.push(ms) },
    })
    const axiosInst = (
      provider as unknown as {
        _axiosInstance: {
          defaults: { adapter?: (config: Record<string, unknown>) => Promise<unknown> }
        }
      }
    )._axiosInstance

    // 1. evaluateTx succeeds after 3 retries (1s, 2s, 4s).
    let evalCalls = 0
    axiosInst.defaults.adapter = async (config) => {
      evalCalls++
      if (evalCalls <= 3) {
        throw Object.assign(new Error('Request failed with status code 429'), {
          isAxiosError: true,
          config,
          response: { status: 429, headers: {}, data: '' },
        })
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
        data: { result: { EvaluationResult: { 'certificate:0': { memory: 1000, steps: 2000 } } } },
      }
    }
    const evalResult = await (
      provider as unknown as { evaluateTx: (cbor: string) => Promise<unknown[]> }
    ).evaluateTx('84a40080018002000300a0f5f6')
    expect(evalCalls).toBe(4)
    expect(sleeps).toEqual([1_000, 2_000, 4_000])
    expect(evalResult).toEqual([{ tag: 'CERT', index: 0, budget: { mem: 1000, steps: 2000 } }])

    // 2. evaluateTx exhausts 3 retries honouring Retry-After: 120 capped at 30s -> maps to RATE_LIMIT_BUILD_MESSAGE.
    sleeps.length = 0
    evalCalls = 0
    axiosInst.defaults.adapter = async (config) => {
      evalCalls++
      throw Object.assign(new Error('Request failed with status code 429'), {
        isAxiosError: true,
        config,
        response: { status: 429, headers: { 'retry-after': '120' }, data: '' },
      })
    }
    let evalErr: unknown
    try {
      await (provider as unknown as { evaluateTx: (cbor: string) => Promise<unknown[]> }).evaluateTx(
        '84a40080018002000300a0f5f6',
      )
    } catch (err) {
      evalErr = err
    }
    expect(evalCalls).toBe(4)
    expect(sleeps).toEqual([30_000, 30_000, 30_000])
    expect(formatBrowserProviderError(evalErr, cfg, 'preprod', 'build').message).toBe(RATE_LIMIT_BUILD_MESSAGE)
    const wrappedEvalErr = new Error(`script evaluation failed: ${String(evalErr)}`, { cause: evalErr })
    expect(formatBrowserProviderError(wrappedEvalErr, cfg, 'preprod', 'build').message).toBe(
      RATE_LIMIT_BUILD_MESSAGE,
    )

    // 3. submitTx on 429 must NOT be retried (1 call, 0 sleeps) for Demeter, Koios (submittx), and Yaci (tx/submit).
    const submitConfigs = [
      cfg,
      { kind: 'koios' as const },
      { kind: 'yaci' as const, url: 'http://127.0.0.1:8080/api/v1' },
    ]
    for (const submitCfg of submitConfigs) {
      const subSleeps: number[] = []
      let submitCalls = 0
      const pSub = createChainProvider(submitCfg, 'preprod', undefined, {
        sleep: async (ms) => {
          subSleeps.push(ms)
        },
      })
      const axSub = (
        pSub as unknown as {
          _axiosInstance: {
            defaults: { adapter?: (config: Record<string, unknown>) => Promise<unknown> }
          }
        }
      )._axiosInstance
      axSub.defaults.adapter = async (config) => {
        submitCalls++
        throw Object.assign(new Error('Request failed with status code 429'), {
          isAxiosError: true,
          config,
          response: { status: 429, headers: {}, data: '' },
        })
      }
      await expect(pSub.submitTx('84a40080018002000300a0f5f6')).rejects.toBeDefined()
      expect(submitCalls, submitCfg.kind).toBe(1)
      expect(subSleeps, submitCfg.kind).toEqual([])
    }
  })

  it('treats HTTP 429 on submit after signing as Unknown (never a ledger rejection, never "nothing was sent")', async () => {
    const mesh429 = JSON.stringify({ data: '', headers: {}, status: 429 })
    expect(isRecognisedLedgerRejection(mesh429)).toBe(false)
    expect(isRecognisedLedgerRejection({ response: { status: 429, data: 'rate limit' } })).toBe(false)

    const env = await setupFakeChain({
      walletSubmit: async () => {
        throw new Error('Failed to fetch')
      },
      providerSubmit: async () => {
        throw mesh429
      },
    })
    await env.api.connect('lace')
    await env.api.buildTx('open', { groupId: 'core', poolId: POOL_A })

    let caught: unknown
    try {
      await env.api.open('core', POOL_A)
    } catch (err) {
      caught = err
    }
    expect(isSubmitUncertain(caught)).toBe(true)
    expect((caught as Error).message).toContain('may have been sent')
    expect((caught as Error).message).not.toMatch(/nothing was sent/i)
    expect(env.counts().signCalls).toBe(1)
    expect((await env.api.getPendingTx())?.uncertain).toBe(true)
  })

  it('rejects yaci from localStorage, requires __VIGIL_DEVNET_PROXY__ for /yaci-api, and shares the same predicate in getLightNetworkInfo', async () => {
    const store = makeMemoryStorage()
    saveStoredProvider({ kind: 'yaci', url: 'http://127.0.0.1:8080/api/v1' }, store)
    expect(loadStoredProvider(store)).toBeNull()
    saveStoredProvider({ kind: 'yaci', url: 'https://evil.example/api/v1' }, store)
    expect(loadStoredProvider(store)).toBeNull()

    // Loopback URLs always count as local devnet regardless of devnetProxy.
    expect(isLocalDevnetUrl('http://localhost:8080/api/v1', undefined, false)).toBe(true)
    expect(isLocalDevnetUrl('http://127.0.0.1:8080/api/v1', undefined, false)).toBe(true)
    expect(isLocalDevnetUrl('http://[::1]:8080/api/v1', undefined, false)).toBe(true)

    // With devnetProxy=false (production `vite build`), `/yaci-api` (relative or same-origin) must NOT count as local devnet.
    expect(isLocalDevnetUrl('/yaci-api', 'http://app.example:5199', false)).toBe(false)
    expect(isLocalDevnetUrl('/yaci-api/blocks/latest', 'http://app.example:5199', false)).toBe(false)
    expect(isLocalDevnetUrl('http://app.example:5199/yaci-api', 'http://app.example:5199', false)).toBe(false)
    expect(
      isLocalDevnetProvider({ kind: 'yaci', url: '/yaci-api' }, 'http://app.example:5199', false),
    ).toBe(false)

    // With devnetProxy=true (Vite dev server with loopback root .env INDEXER_URL, e.g. FRONTEND_HOST=0.0.0.0),
    // `/yaci-api` and same-origin `/yaci-api` count even from a non-loopback origin, while remote origins still fail.
    expect(isLocalDevnetUrl('/yaci-api', 'http://192.168.64.3:5173', true)).toBe(true)
    expect(isLocalDevnetUrl('http://192.168.64.3:5173/yaci-api', 'http://192.168.64.3:5173', true)).toBe(true)
    expect(isLocalDevnetUrl('https://evil.example/api/v1', 'http://192.168.64.3:5173', true)).toBe(false)
    expect(isLocalDevnetUrl('https://evil.example/yaci-api', 'http://127.0.0.1:5173', true)).toBe(false)
    expect(isLocalDevnetUrl('http://10.0.0.5:8080/api/v1', 'http://127.0.0.1:5173', true)).toBe(false)
    expect(isLocalDevnetProvider({ kind: 'yaci', url: 'https://evil.example/api/v1' }, undefined, true)).toBe(false)

    // getLightNetworkInfo() uses the exact same predicate for landing and /how labels.
    expect(
      getLightNetworkInfo({
        env: { VITE_INDEXER_URL: 'https://evil.example/api/v1' },
        rootIndexerUrl: '',
        devnetServiceUrl: '',
        origin: 'http://app.example:5199',
        devnetProxy: false,
      }),
    ).toMatchObject({ isDevnet: false, devnetServiceUrl: null })
    expect(
      getLightNetworkInfo({
        env: { VITE_INDEXER_URL: '/yaci-api' },
        rootIndexerUrl: '',
        devnetServiceUrl: '',
        origin: 'http://app.example:5199',
        devnetProxy: false,
      }),
    ).toMatchObject({ isDevnet: false, devnetServiceUrl: null })
    expect(
      getLightNetworkInfo({
        env: {},
        rootIndexerUrl: 'http://localhost:8080/api/v1/',
        devnetServiceUrl: '/devnet-api',
        origin: 'http://192.168.64.3:5173',
        devnetProxy: true,
      }),
    ).toMatchObject({ isDevnet: true, devnetServiceUrl: '/devnet-api' })
    expect(
      getLightNetworkInfo({
        env: { VITE_INDEXER_URL: 'http://127.0.0.1:8080/api/v1' },
        rootIndexerUrl: '',
        devnetServiceUrl: '',
        origin: 'http://app.example:5199',
        devnetProxy: false,
      }),
    ).toMatchObject({ isDevnet: true, devnetServiceUrl: null })

    // A remote yaci URL or unproxied `/yaci-api` must never offer or construct the devnet wallet, write a seed, or POST topup.
    const env = await setupFakeChain({})
    const walletStore = makeMemoryStorage()
    let fetchCalls = 0
    const trackedFetch: typeof fetch = async () => {
      fetchCalls++
      return new Response('{}', { status: 200 })
    }
    const remoteYaci = { kind: 'yaci' as const, url: 'https://evil.example/api/v1' }
    await expect(
      createDevnetWallet({
        config: remoteYaci,
        provider: env.provider,
        storage: walletStore,
        devnetServiceUrl: 'https://evil.example',
        fetch: trackedFetch,
      }),
    ).rejects.toThrow(/only available on a local Yaci devnet/)
    await expect(
      createDevnetWallet({
        config: { kind: 'yaci', url: '/yaci-api' },
        provider: env.provider,
        storage: walletStore,
        devnetServiceUrl: '/devnet-api',
        fetch: trackedFetch,
      }),
    ).rejects.toThrow(/only available on a local Yaci devnet/)
    expect(walletStore.getItem('vigil.devnet.wallet.v1')).toBeNull()
    expect(fetchCalls).toBe(0)

    const remoteApi = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => remoteYaci,
      createProvider: () => env.provider,
      storage: walletStore,
      fetch: trackedFetch,
    })
    expect(remoteApi.getSetupStatus().isDevnet).toBeUndefined()
    expect(await remoteApi.detectWallets()).toEqual([])
    await expect(remoteApi.connect(DEVNET_WALLET_ID)).rejects.toThrow(/only available on a local Yaci devnet/)
    expect(walletStore.getItem('vigil.devnet.wallet.v1')).toBeNull()
    expect(fetchCalls).toBe(0)
  })

  it('resolveViteDevnetConfig enables proxy only on serve with loopback INDEXER_URL and warns safely when ignoring remote URLs', () => {
    // serve + loopback -> enabled, no warning.
    expect(
      resolveViteDevnetConfig({
        command: 'serve',
        isVitest: false,
        rawIndexerUrl: 'http://localhost:8080/api/v1/',
      }),
    ).toEqual({
      rootIndexerUrl: 'http://localhost:8080/api/v1/',
      devnetServiceUrl: '/devnet-api',
      hasDevnetProxy: true,
      ignoredWarning: null,
    })

    // build + loopback -> always disabled, no warning.
    expect(
      resolveViteDevnetConfig({
        command: 'build',
        isVitest: false,
        rawIndexerUrl: 'http://localhost:8080/api/v1/',
      }),
    ).toEqual({
      rootIndexerUrl: '',
      devnetServiceUrl: '',
      hasDevnetProxy: false,
      ignoredWarning: null,
    })

    // serve + remote URL with query/secret -> ignored, one-line warning prints host only (no query/token).
    const ignored = resolveViteDevnetConfig({
      command: 'serve',
      isVitest: false,
      rawIndexerUrl: 'https://remote.example:8080/api/v1?api_key=supersecret',
    })
    expect(ignored.hasDevnetProxy).toBe(false)
    expect(ignored.rootIndexerUrl).toBe('')
    expect(ignored.ignoredWarning).toContain('remote.example:8080')
    expect(ignored.ignoredWarning).toContain('frontend/.env.local')
    expect(ignored.ignoredWarning).not.toContain('supersecret')
    expect(ignored.ignoredWarning).not.toContain('/api/v1')

    // Demeter key-in-hostname or invalid raw secret is redacted.
    const demeterWarn = formatIgnoredIndexerWarning(
      'https://dmtr_secretkey123.cardano-preprod.blockfrost-m1.demeter.run/api/v0',
    )
    expect(demeterWarn).not.toContain('dmtr_secretkey123')
    expect(demeterWarn).toContain('[redacted].cardano-preprod.blockfrost-m1.demeter.run')

    const badWarn = formatIgnoredIndexerWarning('not-a-url-secret-token')
    expect(badWarn).toContain('(invalid URL)')
    expect(badWarn).not.toContain('secret-token')
  })

  it('reports a clear local-devnet hint on failed fetch, 502, and proxy 500 (including top-up) and leaves no seed stored', async () => {
    const localYaci = { kind: 'yaci' as const, url: 'http://127.0.0.1:8080/api/v1' }
    expect(formatBrowserProviderError(new Error('HTTP 502 Bad Gateway'), localYaci).message).toBe(
      DEVNET_UNREACHABLE_MESSAGE,
    )
    expect(formatBrowserProviderError(new TypeError('Failed to fetch'), localYaci).message).toBe(
      DEVNET_UNREACHABLE_MESSAGE,
    )
    expect(
      formatBrowserProviderError(
        JSON.stringify({ data: '', headers: {}, status: 500 }),
        localYaci,
      ).message,
    ).toBe(DEVNET_UNREACHABLE_MESSAGE)
    expect(DEVNET_UNREACHABLE_MESSAGE).toContain('just dev')
    expect(DEVNET_UNREACHABLE_MESSAGE).toContain('then try again')

    const env = await setupFakeChain({})
    const walletStore = makeMemoryStorage()
    await expect(
      createDevnetWallet({
        config: localYaci,
        provider: env.provider,
        storage: walletStore,
        devnetServiceUrl: 'http://127.0.0.1:8787',
        fetch: async () => new Response('Bad Gateway', { status: 502 }),
      }),
    ).rejects.toThrow(DEVNET_UNREACHABLE_MESSAGE)
    expect(walletStore.getItem('vigil.devnet.wallet.v1')).toBeNull()

    // Vite proxy returns HTTP 500 with an empty body when devnet-service is not listening.
    await expect(
      createDevnetWallet({
        config: localYaci,
        provider: env.provider,
        storage: walletStore,
        devnetServiceUrl: 'http://127.0.0.1:8787',
        fetch: async () => new Response('', { status: 500 }),
      }),
    ).rejects.toThrow(DEVNET_UNREACHABLE_MESSAGE)
    expect(walletStore.getItem('vigil.devnet.wallet.v1')).toBeNull()
  })

  it('gives Core, Solo, and Green distinct case-insensitive group descriptions and falls back for unknown groups', () => {
    expect(groupRuleText('core')).toBe("Vigil's default list of curated pools, ranked by recent delegator return.")
    expect(groupRuleText('CORE')).toBe("Vigil's default list of curated pools, ranked by recent delegator return.")
    expect(groupRuleText('solo')).toBe('Pools run by single-pool operators, ranked by recent delegator return.')
    expect(groupRuleText('Solo')).toBe('Pools run by single-pool operators, ranked by recent delegator return.')
    expect(groupRuleText('green')).toBe(
      'Pools that state they run on renewable energy, ranked by recent delegator return.',
    )
    expect(groupRuleText('GREEN')).toBe(
      'Pools that state they run on renewable energy, ranked by recent delegator return.',
    )
    expect(groupRuleText('custom')).toBe('Curated pools watched by Vigil, ranked by recent delegator return.')
    expect(groupRuleText('constructor')).toBe('Curated pools watched by Vigil, ranked by recent delegator return.')
    expect(groupRuleText('__proto__')).toBe('Curated pools watched by Vigil, ranked by recent delegator return.')
    expect(new Set([groupRuleText('core'), groupRuleText('solo'), groupRuleText('green')]).size).toBe(3)
  })

  it('keeps a failed wallet stake lookup unknown instead of treating Yaci HTTP 500 as inactive', async () => {
    const base = await setupFakeChain({})
    const stubWallet: ConnectedWallet = {
      getNetworkId: async () => 0,
      getChangeAddress: async () => base.walletAddress,
      getLovelace: async () => '10000000',
      getUtxos: async () => [],
      signTx: async () => '',
      submitTx: async () => '',
    }
    const failingGet = async (url: string) => {
      if (url.startsWith('accounts/')) {
        throw Object.assign(new Error('Request failed with status code 500'), {
          response: { status: 500, data: 'Internal Server Error' },
        })
      }
      return base.provider.get(url)
    }
    const failingProvider = Object.assign(Object.create(Object.getPrototypeOf(base.provider)), base.provider, {
      get: failingGet,
    }) as VigilProvider

    const yaciApi = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => ({ kind: 'yaci', url: 'http://127.0.0.1:8080/api/v1' }),
      createProvider: () => failingProvider,
      walletBridge: {
        listWallets: async () => [{ id: 'lace', name: 'Lace' }],
        enable: async () => stubWallet,
        isEnabled: async () => true,
      },
      storage: makeMemoryStorage(),
    })
    const yaciSession = await yaciApi.connect('lace')
    await expect(yaciApi.getDelegation(yaciSession)).rejects.toThrow(/devnet is not answering/)

    const bfApi = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => ({ kind: 'blockfrost', projectId: 'preprodTest1234567890' }),
      createProvider: () => failingProvider,
      walletBridge: {
        listWallets: async () => [{ id: 'lace', name: 'Lace' }],
        enable: async () => stubWallet,
        isEnabled: async () => true,
      },
      storage: makeMemoryStorage(),
    })
    const bfSession = await bfApi.connect('lace')
    await expect(bfApi.getDelegation(bfSession)).rejects.toThrow()
  })

  it('names the target pool by ticker rather than raw pool id in Overview move advice', async () => {
    const env = await setupFakeChain({
      poolMetrics: {
        [POOL_A]: makePool({ id: POOL_A, ticker: 'ALPHA', name: 'Alpha Pool', retiringEpoch: 332, recent: recent(0.05) }),
        [POOL_B]: makePool({ id: POOL_B, ticker: 'BETA', name: 'Beta Pool', recent: recent(0.045) }),
        [POOL_C]: makePool({ id: POOL_C, ticker: 'GAMMA', name: 'Gamma Pool', recent: recent(0.03) }),
      },
    })
    const session = await env.api.connect('lace')
    const derived = deriveAccount(
      {
        ownerKeyHash: env.ownerPkh,
        settingsPolicy: env.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    env.accountInfos.set(derived.rewardAddress, {
      active: true,
      poolId: POOL_A,
      balance: '5000000000',
      rewards: '0',
      withdrawals: '0',
    })

    const account = await env.api.getAccount(session)
    expect(account).not.toBeNull()
    expect(account!.advice.action).toBe('move')
    if (account!.advice.action === 'move') {
      expect(account!.advice.to.ticker).toBe('BETA')
    }
    expect(account!.advice.reason).toContain('Move to BETA:')
    expect(account!.advice.reason).not.toContain(POOL_B)
  })

  it('omits return figure for pools with zero blocks in the last two epochs and ranks producing pools first', () => {
    const deadPool = makePool({
      id: POOL_A,
      ticker: 'KELP',
      name: 'Kelp Staking',
      saturation: 0,
      recent: [
        { epoch: 9, blocks: 0, delegatorReturn: 0 },
        { epoch: 8, blocks: 0, delegatorReturn: 0 },
        { epoch: 7, blocks: 0, delegatorReturn: 0 },
      ],
    })
    const stoppedProducer = makePool({
      id: POOL_B,
      ticker: 'NORTH',
      name: 'North Star Pool',
      saturation: 0.4,
      recent: [
        { epoch: 9, blocks: 0, delegatorReturn: 0 },
        { epoch: 8, blocks: 0, delegatorReturn: 0 },
        { epoch: 7, blocks: 4, delegatorReturn: 0.0342 },
      ],
    })
    const healthyProducer = makePool({
      id: POOL_C,
      ticker: 'TIDE',
      name: 'Tide Pool',
      saturation: 0.35,
      recent: [
        { epoch: 9, blocks: 5, delegatorReturn: 0.033 },
        { epoch: 8, blocks: 4, delegatorReturn: 0.033 },
        { epoch: 7, blocks: 5, delegatorReturn: 0.033 },
      ],
    })

    const mappedDead = mapPoolMetrics(deadPool, 'preprod')
    expect(mappedDead.health).toBe('ineligible')
    expect(mappedDead.ineligibleReason).toBe('2 of last 2 epochs without blocks')
    expect(mappedDead.saturation).toBe(0)
    expect(annualisedReturn(mappedDead)).toBeNull()

    const mappedStopped = mapPoolMetrics(stoppedProducer, 'preprod')
    expect(mappedStopped.health).toBe('ineligible')
    expect(mappedStopped.ineligibleReason).toBe('2 of last 2 epochs without blocks')
    expect(annualisedReturn(mappedStopped)).toBeNull()

    const mappedHealthy = mapPoolMetrics(healthyProducer, 'preprod')
    expect(mappedHealthy.health).toBe('healthy')
    expect(annualisedReturn(mappedHealthy)).toBeCloseTo(0.033, 6)

    // Producing pools stay ahead of non-producing pools even when one is flagged by an incident.
    const ranked = rankPools(
      [deadPool, stoppedProducer, healthyProducer],
      'preprod',
      new Set([POOL_B, POOL_C]),
    )
    expect(ranked.map((p) => p.ticker)).toEqual(['TIDE', 'NORTH', 'KELP'])

    // Without producingIds (e.g. preprod), a no-block pool sorts below an ineligible pool that has a real 0.00% return.
    const saturatedZeroReturn = makePool({
      id: POOL_B,
      ticker: 'SATZ',
      saturation: 0.96,
      recent: [
        { epoch: 9, blocks: 2, delegatorReturn: 0 },
        { epoch: 8, blocks: 1, delegatorReturn: 0 },
      ],
    })
    const rankedWithoutProducing = rankPools([deadPool, saturatedZeroReturn], 'preprod')
    expect(rankedWithoutProducing.map((p) => p.ticker)).toEqual(['SATZ', 'KELP'])
  })
})

import {
  type AccountInfo,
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
  deriveAccount,
  encodeOpenMetadata,
  encodeRebalanceMetadata,
  feeOutputLovelace,
  formatDecision,
  hasBundledBlueprint,
  type PoolEpochMetrics,
  type PoolMetrics,
  type PoolSource,
  settingsRefFor,
  type VigilConfig,
  type VigilProvider,
  vigilSettingsData,
} from 'vigil-off-chain'
import { defaultDeployment, isDeploymentConfigured, type VigilDeployment } from './deployment'
import { type ConnectedWallet, createLiveApi, type WalletBridge } from './live'
import { getAppMode } from './mode'
import {
  clearStoredProvider,
  createBrowserMetadataSource,
  createBrowserPoolSource,
  createChainProvider,
  formatBrowserProviderError,
  KOIOS_PUBLIC_URLS,
  koiosBaseUrl,
  loadEnvProvider,
  loadStoredProvider,
  PROVIDER_TROUBLE_MESSAGE,
  saveStoredProvider,
  type StorageLike,
} from './provider'
import { isTxRejected, TX_REJECTED } from './types'
import { closeQuote, reclaimQuote, vigilFee, withdrawQuote } from '../lib/fees'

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

async function setupFakeChain(options: {
  groups?: Record<string, string[]>
  paused?: boolean
  walletNetworkId?: number
  declineSign?: boolean
  submitError?: Error
  poolMetrics?: Record<string, PoolMetrics>
  metadataEntries?: Array<{ tx_hash: string; json_metadata: unknown }>
}) {
  const fetcher = new OfflineFetcher('preprod')
  fetcher.addProtocolParameters(DEFAULT_PROTOCOL_PARAMETERS)

  const accountInfos = new Map<string, AccountInfo>()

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
        const addr = path.slice('accounts/'.length)
        const info = accountInfos.get(addr)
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
      const info = accountInfos.get(addr)
      if (!info) throw JSON.stringify({ status: 404, data: { message: 'Not Found' } })
      return info
    },
    submitTx: async (): Promise<string> => {
      if (options.submitError) throw options.submitError
      return 'fe'.repeat(32)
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
    getUtxos: async () => meshWallet.getUtxos(),
    signTx: async (tx: string, partialSign?: boolean) => {
      if (options.declineSign) throw { code: 2, info: 'User declined to sign' }
      return meshWallet.signTx(tx, partialSign)
    },
    submitTx: async (tx: string) => provider.submitTx(tx),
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
  })

  return {
    api,
    fetcher,
    provider,
    ownerPkh,
    walletAddress,
    settingsRef,
    accountInfos,
    storage,
    counts: () => ({ poolFetches, blockFetches, settingsFetches }),
  }
}

describe('Mode, provider storage, and setup guards', () => {
  it('defaults to live mode and enters demo mode only with ?demo or ?s=', () => {
    expect(getAppMode('')).toBe('live')
    expect(getAppMode('?foo=bar')).toBe('live')
    expect(getAppMode('?demo')).toBe('demo')
    expect(getAppMode('?demo=1')).toBe('demo')
    expect(getAppMode('?s=account')).toBe('demo')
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
      hasProvider: false,
      providerLabel: null,
    })
    await expect(api.getGroups()).rejects.toThrow(/No chain provider configured/i)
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

    // Built withdraw tx matches computed exact fee output and network fee.
    const builtWd = await env.api.buildTx('withdraw')
    expect(builtWd.networkFeeLovelace).toBeGreaterThan(0n)
    expect(builtWd.vigilFeeLovelace).toBe(account.minFeeLovelace)

    const wdQuote = withdrawQuote(account, builtWd.networkFeeLovelace, builtWd.vigilFeeLovelace)
    expect(wdQuote.feeLovelace).toBe(account.minFeeLovelace)
    expect(wdQuote.totalLovelace).toBe(8_000_000n - account.minFeeLovelace - builtWd.networkFeeLovelace)

    const clQuote = closeQuote(account, 280_000n, builtWd.vigilFeeLovelace)
    expect(clQuote.feeLovelace).toBe(account.minFeeLovelace)

    // Full reclaim deducts network fee from moved ADA; partial reclaim delivers exact requested amount.
    const fullRec = reclaimQuote(account, account.lovelace, 170_000n)
    expect(fullRec.totalLovelace).toBe(account.lovelace - 170_000n)
    const partRec = reclaimQuote(account, 3_000_000_000n, 170_000n)
    expect(partRec.totalLovelace).toBe(3_000_000_000n)
  })

  it('builds activity from label 84445 rebalance metadata for this account only and formats reasons via optimizer', async () => {
    const env = await setupFakeChain({})
    await env.api.connect('lace')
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
    const otherHash = '55'.repeat(28)
    const reason = { code: 'retiring' as const, retiringEpoch: 335 }

    const envWithMeta = await setupFakeChain({
      metadataEntries: [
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
      ],
    })
    const session2 = await envWithMeta.api.connect('lace')
    const derived2 = deriveAccount(
      {
        ownerKeyHash: envWithMeta.ownerPkh,
        settingsPolicy: envWithMeta.settingsRef.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        group: 'core',
        feeBps: DEPLOYMENT.feeBps,
        treasury: TREASURY,
      },
      0,
    )
    const apiWithMove = createLiveApi({
      deployment: DEPLOYMENT,
      getProviderConfig: () => ({ kind: 'blockfrost', projectId: 'preprod_test_key' }),
      createProvider: () => envWithMeta.provider,
      createPoolSource: () => ({
        fetchPools: async () => [
          makePool({ id: POOL_A, ticker: 'ALPH', retiringEpoch: 335 }),
          makePool({ id: POOL_B, ticker: 'BETA', recent: recent(0.04) }),
        ],
      }),
      walletBridge: {
        listWallets: async () => [{ id: 'lace', name: 'Lace' }],
        enable: async () => {
          throw new Error('not needed')
        },
        isEnabled: async () => false,
      },
      storage: makeMemoryStorage(),
      fetch: async () =>
        new Response(
          JSON.stringify([
            {
              tx_hash: 'tx_mine',
              json_metadata: toIndexerJson(
                encodeRebalanceMetadata({
                  accountHash: derived2.scriptHash,
                  fromPool: POOL_A,
                  toPool: POOL_B,
                  reason,
                  epoch: 330,
                }),
              ),
            },
            {
              tx_hash: 'tx_other',
              json_metadata: toIndexerJson(
                encodeRebalanceMetadata({
                  accountHash: coreDerived.scriptHash,
                  fromPool: POOL_A,
                  toPool: POOL_B,
                  reason,
                  epoch: 328,
                }),
              ),
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    })

    envWithMeta.accountInfos.set(derived2.rewardAddress, {
      active: true,
      poolId: POOL_B,
      balance: '10000000000',
      rewards: '0',
      withdrawals: '0',
    })
    const activity = await apiWithMove.getActivity(session2)
    expect(activity).toHaveLength(1)
    expect(activity[0]).toEqual({
      txHash: 'tx_mine',
      epoch: 330,
      from: 'ALPH',
      to: 'BETA',
      reason: formatDecision({ action: 'move', poolId: 'BETA', reason }),
    })
    // Also verify pools ranking puts eligible BETA before retiring ALPH.
    const groups = await apiWithMove.getGroups()
    expect(groups[0]!.pools.map((p) => p.ticker)).toEqual(['BETA', 'ALPH'])
    expect(groups[0]!.pools[0]!.health).toBe('healthy')
    expect(groups[0]!.pools[1]!.health).toBe('retiring')
  })

  it('maps CIP-30 wallet rejection to TX_REJECTED and surfaces ledger submit errors', async () => {
    const declined = await setupFakeChain({ declineSign: true })
    await declined.api.connect('lace')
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
    expect(env.counts()).toEqual({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })

    // Repeating within TTL hits cache with zero extra requests.
    await env.api.getGroups()
    await env.api.getAccount(session)
    expect(env.counts()).toEqual({ poolFetches: 1, blockFetches: 1, settingsFetches: 1 })

    // Explicit invalidation (Retry / provider change) forces a fresh fetch.
    env.api.invalidateCache?.()
    await env.api.getGroups()
    expect(env.counts()).toEqual({ poolFetches: 2, blockFetches: 2, settingsFetches: 2 })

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

  it('maps stale-provider submit errors to PROVIDER_TROUBLE_MESSAGE and never flips a confirmed tx back to pending', async () => {
    const staleSubmit = await setupFakeChain({
      submitError: new Error(
        'ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"',
      ),
    })
    await staleSubmit.api.connect('lace')
    await expect(staleSubmit.api.open('core', POOL_A)).rejects.toThrow(PROVIDER_TROUBLE_MESSAGE)

    // After confirmation, a stale storage read or lagging provider never returns the tx as pending.
    const env = await setupFakeChain({})
    await env.api.connect('lace')
    const txHash = 'fe'.repeat(32)
    env.fetcher.addUTxOs([
      {
        input: { txHash, outputIndex: 0 },
        output: { address: env.walletAddress, amount: [{ unit: 'lovelace', quantity: '10000000' }] },
      },
    ])
    env.storage.setItem('vigil.pending.v1', JSON.stringify({ kind: 'deposit', txHash }))
    await env.api.awaitConfirmation(txHash)
    // Simulate a stale storage/re-read containing the already-confirmed tx hash.
    env.storage.setItem('vigil.pending.v1', JSON.stringify({ kind: 'deposit', txHash }))
    expect(await env.api.getPendingTx()).toBeNull()
    // Calling awaitConfirmation again returns immediately without polling.
    await env.api.awaitConfirmation(txHash)
  })
})

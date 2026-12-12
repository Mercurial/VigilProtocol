import {
  deserializeAddress,
  MeshWallet,
  serializePoolId,
  YaciProvider,
} from '@meshsdk/core'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FEE_BPS,
  hasBundledBlueprint,
  launchSettings,
  toPoolKeyHash,
  type VigilConfig,
} from 'vigil-off-chain'
import { resolveNetwork, signAndSubmit, waitForTx } from 'vigil-off-chain/node'
import type { VigilDeployment } from '../src/api/deployment.ts'
import { type ConnectedWallet, createLiveApi, type WalletBridge } from '../src/api/live.ts'
import type { StorageLike } from '../src/api/provider.ts'

// Live-mode end-to-end test driving `createLiveApi` (`src/api/live.ts`) against
// an ephemeral Yaci DevKit devnet using a throwaway mnemonic wallet.
// Invoked via `just test-frontend-e2e` (excluded from `just test`).

const indexerUrl = (process.env.INDEXER_URL ?? '').trim()
const adminUrl = (process.env.YACI_ADMIN_URL ?? 'http://localhost:10000').trim()
const canRun = indexerUrl !== '' && hasBundledBlueprint()

function memoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

async function addressLovelace(provider: YaciProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address)
  return utxos.reduce((sum, u) => {
    const coin = u.output.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0'
    return sum + BigInt(coin)
  }, 0n)
}

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean = () => true, timeoutMs = 45_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastErr: unknown
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (ok(value)) return value
    } catch (err) {
      lastErr = err
    }
    await new Promise<void>((r) => setTimeout(r, 1_500))
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Timed out after ${timeoutMs}ms`)
}

async function freshWallet(provider: YaciProvider) {
  const brewed = MeshWallet.brew()
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(' ')
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: 'mnemonic', words },
  })
  await wallet.init()
  const address = await wallet.getChangeAddress()
  const pkh = deserializeAddress(address).pubKeyHash
  return { wallet, address, pkh }
}

async function fundWallet(provider: YaciProvider, address: string): Promise<void> {
  for (const ada of ['10', '500']) {
    const before = await poll(() => addressLovelace(provider, address))
    const target = before + BigInt(ada) * 1_000_000n
    await poll(() => provider.addressTopup(address, ada))
    await poll(() => addressLovelace(provider, address), (bal) => bal >= target)
  }
}

async function discoverDevnetPool(provider: YaciProvider): Promise<{ poolHash: string; poolBech32: string }> {
  const block = (await provider.get('blocks/latest')) as { slot_leader?: string }
  if (block?.slot_leader) {
    const poolHash = toPoolKeyHash(block.slot_leader)
    return { poolHash, poolBech32: serializePoolId(poolHash) }
  }
  throw new Error('Could not discover a stake pool id from blocks/latest')
}

function mnemonicWalletBridge(
  owner: { wallet: MeshWallet; address: string },
  provider: YaciProvider,
): WalletBridge {
  // Query `provider` directly rather than `owner.wallet.getUtxos()`, because
  // MeshWallet wraps its fetcher in CachedFetcher and would serve stale UTxOs
  // after `liveApi` submits through its own YaciProvider instance.
  const connected: ConnectedWallet = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => owner.address,
    getLovelace: async () => (await addressLovelace(provider, owner.address)).toString(),
    getUtxos: async () => provider.fetchAddressUTxOs(owner.address),
    signTx: async (tx: string, partialSign?: boolean) => owner.wallet.signTx(tx, partialSign),
    submitTx: async (tx: string) => provider.submitTx(tx),
  }
  return {
    listWallets: async () => [{ id: 'devnet-mnemonic', name: 'Devnet Mnemonic Wallet' }],
    enable: async () => connected,
    isEnabled: async () => true,
  }
}

describe('Frontend liveApi end-to-end on Yaci devnet', () => {
  it.runIf(canRun)(
    'connects, opens an account, deposits, checks Overview, reclaims partial, closes, and reclaims all',
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl)
      const { poolHash, poolBech32 } = await poll(() => discoverDevnetPool(provider))

      const admin = await freshWallet(provider)
      const owner = await freshWallet(provider)
      const operator = await freshWallet(provider)
      const treasury = await freshWallet(provider)

      await fundWallet(provider, admin.address)
      await fundWallet(provider, owner.address)

      const network = await poll(() =>
        resolveNetwork(
          {
            network: 'preprod',
            networkId: 0,
            provider: { kind: 'yaci', url: indexerUrl, adminUrl },
          },
          provider,
        ),
      )

      const initialConfig: VigilConfig = {
        operator: { kind: 'key', hash: operator.pkh },
        paused: false,
        groups: { core: [poolHash] },
      }
      const launch = await launchSettings({
        provider,
        wallet: admin.wallet,
        network,
        applyDelay: 0,
        config: initialConfig,
      })
      const settingsTxHash = await signAndSubmit(launch.built)
      await waitForTx(provider, settingsTxHash, admin.address, 45_000)

      const deployment: VigilDeployment = {
        ...launch.deployment,
        network: 'preprod',
        treasury: treasury.address,
        feeBps: DEFAULT_FEE_BPS,
      }

      const api = createLiveApi({
        deployment,
        getProviderConfig: () => ({ kind: 'yaci', url: indexerUrl }),
        networkInput: network,
        // Plain Yaci has no Vigil metrics service. Keep eligibility deterministic in this transaction test.
        createPoolSource: () => ({
          fetchPools: async (ids) => ids.filter((id) => id === poolBech32).map((id) => ({
            id,
            ticker: 'YACI',
            name: 'Yaci devnet pool',
            retired: false,
            retiringEpoch: null,
            saturation: 0.25,
            margin: 0.01,
            fixedCost: 340_000_000n,
            pledge: 0n,
            pledgeMet: true,
            recent: [{ epoch: 2, blocks: 1, delegatorReturn: 0.03 }, { epoch: 1, blocks: 1, delegatorReturn: 0.03 }],
          })),
        }),
        walletBridge: mnemonicWalletBridge(owner, provider),
        storage: memoryStorage(),
        confirmIntervalMs: 1_500,
        confirmTimeoutMs: 60_000,
      })

      // 1. Setup & wallet connection
      const setup = api.getSetupStatus()
      expect(setup.deployed).toBe(true)
      expect(setup.hasProvider).toBe(true)

      const wallets = await api.detectWallets()
      expect(wallets.map((w) => w.id)).toEqual(['devnet-mnemonic'])
      const session = await api.connect('devnet-mnemonic')
      expect(session.network).toBe('preprod')
      expect(session.lovelace).toBeGreaterThan(100_000_000n)

      // 2. Groups & initial empty account state
      const groups = await api.getGroups()
      expect(groups).toHaveLength(1)
      expect(groups[0]!.id).toBe('core')
      expect(groups[0]!.pools.map((p) => p.id)).toContain(poolBech32)
      expect(await api.getAccount(session)).toBeNull()

      // 3. Open account (preview fee + sign/submit + confirm)
      const openQuote = await api.buildTx('open', { groupId: 'core', poolId: poolBech32 })
      expect(openQuote.networkFeeLovelace).toBeGreaterThan(0n)
      expect(openQuote.vigilFeeLovelace).toBe(0n)
      const opened = await api.open('core', poolBech32)
      await api.awaitConfirmation(opened.txHash)

      const afterOpen = await poll(
        () => api.getAccount(session),
        (acc) => acc !== null && acc.status === 'open',
      )
      expect(afterOpen!.group.id).toBe('core')
      expect(afterOpen!.pool.id).toBe(poolBech32)
      expect(afterOpen!.lovelace).toBe(0n)
      expect(afterOpen!.feeBps).toBe(DEFAULT_FEE_BPS)
      expect(afterOpen!.minFeeLovelace).toBeGreaterThan(0n)
      expect(afterOpen!.operatorPaused).toBe(false)

      // 4. Deposit 10 ADA and verify Overview state
      const depQuote = await api.buildTx('deposit', 10_000_000n)
      expect(depQuote.networkFeeLovelace).toBeGreaterThan(0n)
      const deposited = await api.deposit(10_000_000n)
      await api.awaitConfirmation(deposited.txHash)

      const afterDeposit = await poll(
        () => api.getAccount(session),
        (acc) => acc !== null && acc.lovelace === 10_000_000n,
      )
      expect(afterDeposit!.status).toBe('open')
      expect(afterDeposit!.stakedLovelace).toBe(10_000_000n)
      expect(await api.getActivity(session)).toEqual([])

      // 5. Partial reclaim: move 3 ADA back to wallet
      const partQuote = await api.buildTx('reclaim', 3_000_000n)
      expect(partQuote.networkFeeLovelace).toBeGreaterThan(0n)
      const reclaimedPart = await api.reclaim(3_000_000n)
      await api.awaitConfirmation(reclaimedPart.txHash)

      const afterPartial = await poll(
        () => api.getAccount(session),
        (acc) => acc !== null && acc.lovelace === 7_000_000n,
      )
      expect(afterPartial!.status).toBe('open')

      // 6. Close account while 7 ADA still sits at the account address
      const closeQuote = await api.buildTx('close')
      expect(closeQuote.networkFeeLovelace).toBeGreaterThan(0n)
      expect(closeQuote.vigilFeeLovelace).toBe(0n)
      const closed = await api.close()
      await api.awaitConfirmation(closed.txHash)

      const afterClose = await poll(
        () => api.getAccount(session),
        (acc) => acc !== null && acc.status === 'closed',
      )
      expect(afterClose!.lovelace).toBe(7_000_000n)

      // 7. Reclaim all remaining ADA (fee deducted from moved ADA); account disappears
      const sweepQuote = await api.buildTx('reclaim', { lovelace: 'all' })
      expect(sweepQuote.networkFeeLovelace).toBeGreaterThan(0n)
      const swept = await api.reclaim('all')
      await api.awaitConfirmation(swept.txHash)

      const afterSweep = await poll(
        () => api.getAccount(session),
        (acc) => acc === null,
      )
      expect(afterSweep).toBeNull()

      // Wallet's own stake key was never touched by Vigil
      const delegation = await api.getDelegation(session)
      expect(delegation.pool).toBeNull()
    },
    240_000,
  )

  it.runIf(!canRun)('requires INDEXER_URL and a built blueprint', () => {
    throw new Error(
      'Run `just test-frontend-e2e` (starts an ephemeral Yaci devnet) or set INDEXER_URL with a built blueprint.',
    )
  })
})

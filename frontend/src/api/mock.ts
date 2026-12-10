// In-memory mock of VigilApi. Scenario comes from ?s=, &reject=1 makes the next signature fail.
import type {
  Account, ActivityItem, Advice, BuiltTx, Delegation, PendingTx, Pool, PoolEpoch, PoolGroup,
  RewardEpoch, TxKind, TxResult, VigilApi, WalletInfo, WalletSession,
} from './types'
import { TX_REJECTED } from './types'
import { DEPOSIT_LOVELACE, FEE_BPS, MIN_WITHDRAWAL_FEE, closeQuote, withdrawQuote } from '../lib/fees'
import { percent } from '../lib/format'

const EPOCH = 329
const HISTORY_EPOCHS = 20
const DAY = 86_400_000
const EPOCH_329_START = Date.UTC(2026, 11, 6, 21, 44)
const ADA = 1_000_000n
/** stake at which a pool counts as 100% saturated in this mock */
const SATURATION_POINT = 74_600_000n * ADA
const epochTime = (epoch: number, hours: number) =>
  new Date(EPOCH_329_START + (epoch - EPOCH) * 5 * DAY + hours * 3_600_000).toISOString()

const NETWORK_FEE: Record<TxKind, bigint> = {
  open: 289_682n,
  deposit: 168_141n,
  withdraw: 277_883n,
  reclaim: 165_457n,
  close: 282_976n,
}

function seeded(seed: number) {
  let x = seed % 2147483647 || 1
  return () => (x = (x * 16807) % 2147483647) / 2147483647
}
function fakeHex(seed: number, length = 64) {
  const r = seeded(seed)
  return Array.from({ length }, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('')
}
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
function fakeAddress(seed: number, suffix: string, prefix = 'addr_test1q') {
  const r = seeded(seed)
  let s = prefix
  while (s.length < 108 - suffix.length) s += BECH32[Math.floor(r() * 32)]
  return s + suffix
}
function randomHex() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
}

const WALLET_ADDRESS = fakeAddress(7, 'x7k2')
/** Key payment part, script stake part: addr_test1y… */
const ACCOUNT_ADDRESS = fakeAddress(19, 'v3qd', 'addr_test1yr')

interface PoolSpec {
  margin: number
  fixed: number
  pledge: number
  minted: number
  /** epochs without blocks */
  silent?: number[]
}

function pool(ticker: string, name: string, saturation: number, spec: PoolSpec, extra: Partial<Pool> = {}): Pool {
  const seed = ticker.charCodeAt(0) * 97 + ticker.charCodeAt(1) * 13 + ticker.length
  const r = seeded(seed)
  const liveStake = (SATURATION_POINT * BigInt(Math.round(saturation * 1000))) / 1000n
  const expected = Math.max(1, saturation * 56)
  const history: PoolEpoch[] = []
  for (let epoch = EPOCH - HISTORY_EPOCHS; epoch < EPOCH; epoch++) {
    const luck = 0.82 + r() * 0.36
    const blocks = spec.silent?.includes(epoch) ? 0 : Math.round(expected * luck)
    const over = saturation > 1 ? 1 / saturation : 1
    history.push({
      epoch,
      blocks,
      activeStake: (liveStake * BigInt(960 + Math.floor(r() * 50))) / 1000n,
      returnRate: blocks === 0 ? 0 : Number((0.000338 * (blocks / expected) * over * (1 - spec.margin)).toFixed(6)),
    })
  }
  return {
    id: `pool1${fakeHex(seed, 50)}`, ticker, name, health: 'healthy', saturation,
    margin: spec.margin, fixedCost: BigInt(spec.fixed) * ADA, pledge: BigInt(spec.pledge) * ADA,
    liveStake, blocksMinted: spec.minted, history, ...extra,
  }
}

const KELP = pool('KELP', 'Kelpwater Stake', 0.61, { margin: 0.02, fixed: 340, pledge: 500_000, minted: 12_480 })
const NORTH = pool('NORTH', 'Northfield Pool', 0.72, { margin: 0.01, fixed: 340, pledge: 250_000, minted: 9_316, silent: [313, 314, 315] })
const TIDE = pool('TIDE', 'Tideline Staking', 0.48, { margin: 0.015, fixed: 170, pledge: 1_200_000, minted: 7_904 })
const BRISK = pool('BRISK', 'Brisk Pool', 0.88, { margin: 0.03, fixed: 340, pledge: 100_000, minted: 15_227 })
const OAKEN = pool('OAKEN', 'Oaken Stake', 0.55, { margin: 0.02, fixed: 170, pledge: 750_000, minted: 6_642 })
const LUMEN = pool('LUMEN', 'Lumen Pool', 0.66, { margin: 0.025, fixed: 340, pledge: 300_000, minted: 10_871 })
const VALE = pool('VALE', 'Vale Staking', 0.53, { margin: 0.01, fixed: 170, pledge: 2_000_000, minted: 5_130 })

const solo = (t: string, n: string, s: number, pledge: number, minted: number) =>
  pool(t, n, s, { margin: 0.01, fixed: 170, pledge, minted })

/** The operator's order: healthy pools first, then the least saturated. */
function ranked(pools: Pool[]): Pool[] {
  const bad = (p: Pool) => (p.health === 'healthy' ? 0 : 1)
  return [...pools].sort((a, b) => bad(a) - bad(b) || a.saturation - b.saturation)
}

const GROUPS: PoolGroup[] = [
  {
    id: 'core', name: 'Core', rule: 'Established pools with a long record of steady block production.',
    pools: ranked([KELP, NORTH, TIDE, BRISK, OAKEN, LUMEN, VALE]),
  },
  {
    id: 'solo', name: 'Solo operators', rule: 'Pools run by a single independent operator with one pool.',
    pools: ranked([
      solo('FERN', 'Fern Hollow', 0.31, 120_000, 2_214), solo('MOSS', 'Mossbank', 0.22, 80_000, 1_506),
      solo('QUILL', 'Quill Pool', 0.18, 60_000, 1_198), solo('ARBOR', 'Arbor Stake', 0.27, 150_000, 1_873),
      solo('WREN', 'Wren Pool', 0.35, 90_000, 2_655),
    ]),
  },
  {
    id: 'green', name: 'Environmental', rule: 'Pools that run on renewable energy.',
    pools: ranked([
      pool('GALE', 'Gale Power Pool', 0.39, { margin: 0.02, fixed: 340, pledge: 400_000, minted: 3_920 }),
      pool('HYDRO', 'Hydro Stake', 0.52, { margin: 0.015, fixed: 340, pledge: 650_000, minted: 5_771 }),
      pool('CEDAR', 'Cedar Pool', 0.44, { margin: 0.02, fixed: 170, pledge: 200_000, minted: 4_408 }),
      pool('DUNE', 'Dune Stake', 0.29, { margin: 0.01, fixed: 170, pledge: 100_000, minted: 2_067 }),
    ]),
  },
]

const WALLETS: WalletInfo[] = [
  { id: 'lace', name: 'Lace' },
  { id: 'eternl', name: 'Eternl' },
  { id: 'typhon', name: 'Typhon' },
]

// Delegation variants for the "connected, no account" scenarios.
const VARIANTS: Record<string, Pool | null> = {
  healthy: KELP,
  saturated: { ...BRISK, health: 'saturated', saturation: 1.04 },
  retiring: { ...NORTH, health: 'retiring', retiringEpoch: 331 },
  retired: {
    ...OAKEN, health: 'retired', saturation: 0, liveStake: 0n, retiringEpoch: 318,
    history: OAKEN.history.map((h) => (h.epoch >= 318 ? { ...h, blocks: 0, activeStake: 0n, returnRate: 0 } : h)),
  },
  undelegated: null,
}

const stayAdvice = (p: Pool): Advice => ({
  action: 'stay', epoch: EPOCH, reason: `${p.ticker} is producing blocks and is ${percent(p.saturation)}% saturated.`,
})

/** Rewards per epoch for a constant balance; `moves` says which pool earned from which epoch on. */
function rewardHistory(lovelace: bigint, from: number, moves: [number, Pool][]): RewardEpoch[] {
  const out: RewardEpoch[] = []
  for (let epoch = Math.max(from, EPOCH - HISTORY_EPOCHS); epoch < EPOCH; epoch++) {
    const p = [...moves].reverse().find(([e]) => e <= epoch)![1]
    const rate = p.history.find((h) => h.epoch === epoch)?.returnRate ?? 0
    out.push({ epoch, lovelace: (lovelace * BigInt(Math.round(rate * 1e9))) / 1_000_000_000n, pool: p.ticker })
  }
  return out
}

interface AccountSpec {
  lovelace: bigint
  rewards: bigint
  pool?: Pool
  advice?: Advice
  paused?: boolean
  group?: PoolGroup
  history?: RewardEpoch[]
  status?: Account['status']
}
function makeAccount(o: AccountSpec): Account {
  const p = o.pool ?? KELP
  return {
    status: o.status ?? 'open',
    address: ACCOUNT_ADDRESS, group: o.group ?? GROUPS[0], pool: p,
    lovelace: o.lovelace, stakedLovelace: o.lovelace + o.rewards, rewardsLovelace: o.rewards,
    feeBps: FEE_BPS, minFeeLovelace: MIN_WITHDRAWAL_FEE, depositLovelace: DEPOSIT_LOVELACE, operatorPaused: o.paused ?? false,
    advice: o.advice ?? stayAdvice(p), currentEpoch: EPOCH, rewardHistory: o.history ?? [],
  }
}

const act = (epoch: number, from: string, to: string, reason: string, seed: number): ActivityItem => ({
  txHash: fakeHex(seed), epoch, time: epochTime(epoch, 3 + seed), from, to, reason,
})
// A re-delegation in epoch N pays rewards from the new pool from epoch N+2.
const HISTORY = [
  act(316, 'NORTH', 'KELP', 'NORTH produced no blocks in epochs 313 to 315', 11),
  act(305, 'BRISK', 'NORTH', 'BRISK is 104% saturated', 5),
  act(297, 'OAKEN', 'BRISK', 'OAKEN retires in epoch 299', 8),
]

interface World {
  walletsFound: boolean
  session: WalletSession | null
  delegationPool: Pool | null
  account: Account | null
  activity: ActivityItem[]
  pending: PendingTx | null
  failNextLoad: boolean
  hang: boolean
}

const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
const scenario = params.get('s') ?? 'disconnected'
let rejectNext = params.get('reject') === '1'

const session = (lovelace: bigint, network: WalletSession['network'] = 'preprod'): WalletSession => ({
  walletId: 'lace', walletName: 'Lace', network, address: WALLET_ADDRESS, lovelace,
})
const WALLET_START = 1_250_482_913n
const BALANCE = 12_480_251_934n
const REWARDS = 61_730_215n
const txs = new Map<string, { apply: () => void; delay: number }>()

function buildWorld(): World {
  const w: World = {
    walletsFound: true, session: null, delegationPool: VARIANTS.retiring, account: null,
    activity: [], pending: null, failNextLoad: false, hang: false,
  }
  const withAccount = (lovelace: bigint, rewards: bigint, extra: Partial<AccountSpec> = {}) => {
    w.session = session(43_118_402n)
    w.account = makeAccount({
      lovelace, rewards,
      history: rewardHistory(lovelace, 0, [[0, NORTH], [318, KELP]]),
      ...extra,
    })
    w.activity = HISTORY
  }
  switch (scenario) {
    case 'no-wallet': w.walletsFound = false; break
    case 'wrong-network': w.session = { ...session(WALLET_START, 'mainnet'), address: fakeAddress(7, 'x7k2', 'addr1q') }; break
    case 'healthy': case 'saturated': case 'retiring': case 'retired': case 'undelegated':
      w.session = session(WALLET_START)
      w.delegationPool = VARIANTS[scenario]
      break
    case 'account-empty':
      withAccount(0n, 0n, { history: [] })
      w.session = session(WALLET_START - DEPOSIT_LOVELACE - NETWORK_FEE.open)
      w.activity = []
      break
    case 'account-small-rewards':
      withAccount(1_850_000_000n, 624_118n, { history: [{ epoch: 328, lovelace: 624_118n, pool: 'KELP' }] })
      w.activity = []
      break
    case 'account-moving': {
      const retiringKelp: Pool = { ...KELP, health: 'retiring', retiringEpoch: 331 }
      const group: PoolGroup = { ...GROUPS[0], pools: ranked(GROUPS[0].pools.map((p) => (p.id === KELP.id ? retiringKelp : p))) }
      withAccount(BALANCE, REWARDS, {
        pool: TIDE, group,
        advice: { action: 'move', to: TIDE, epoch: EPOCH, reason: 'KELP retires in epoch 331.' },
      })
      w.activity = [act(EPOCH, 'KELP', 'TIDE', 'KELP retires in epoch 331', 14), ...HISTORY]
      break
    }
    case 'account-paused': withAccount(BALANCE, REWARDS, { paused: true }); break
    case 'account-pending': {
      withAccount(BALANCE, REWARDS)
      const total = withdrawQuote(w.account!, NETWORK_FEE.withdraw).totalLovelace!
      const tx: PendingTx = { kind: 'withdraw', txHash: fakeHex(99), lovelace: total }
      w.pending = tx
      txs.set(tx.txHash, { apply: applyWithdraw, delay: 30_000 })
      break
    }
    case 'account-closed':
      withAccount(BALANCE, 0n, { status: 'closed' })
      w.session = session(43_118_402n + 60_302_575n)
      break
    case 'loading': withAccount(BALANCE, REWARDS); w.hang = true; break
    case 'error': withAccount(BALANCE, REWARDS); w.failNextLoad = true; break
    case 'account': withAccount(BALANCE, REWARDS); break
  }
  return w
}

function applyWithdraw() {
  const a = world.account
  if (!a || !world.session) return
  world.session.lovelace += withdrawQuote(a, NETWORK_FEE.withdraw).totalLovelace!
  a.stakedLovelace -= a.rewardsLovelace
  a.rewardsLovelace = 0n
}

const world = buildWorld()
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function data<T>(value: () => T): Promise<T> {
  if (world.hang) return new Promise<T>(() => {})
  await wait(250)
  if (world.failNextLoad) {
    world.failNextLoad = false
    throw new Error('Vigil data service unreachable')
  }
  return structuredClone(value())
}

async function sign(apply: () => void): Promise<TxResult> {
  await wait(1400)
  if (rejectNext) {
    rejectNext = false
    const e = new Error('The user declined to sign.')
    e.name = TX_REJECTED
    throw e
  }
  const txHash = randomHex()
  txs.set(txHash, { apply, delay: 3000 })
  return { txHash }
}

function requireAccount(): { a: Account; s: WalletSession } {
  if (!world.account || !world.session) throw new Error('No account')
  return { a: world.account, s: world.session }
}

/** The groups as the chain sees them now: the wallet's own pool variant and the account's group replace the static copies. */
function currentGroups(): PoolGroup[] {
  const acct = world.account
  const d = world.session && !acct ? world.delegationPool : null
  return GROUPS.map((g) => {
    if (acct && acct.group.id === g.id) return acct.group
    if (d && g.pools.some((p) => p.id === d.id)) return { ...g, pools: ranked(g.pools.map((p) => (p.id === d.id ? d : p))) }
    return g
  })
}

function reasonToLeave(current: Pool, group: PoolGroup): string {
  switch (current.health) {
    case 'retiring': return `${current.ticker} retires in epoch ${current.retiringEpoch}.`
    case 'retired': return `${current.ticker} retired in epoch ${current.retiringEpoch}.`
    case 'saturated': return `${current.ticker} is ${percent(current.saturation)}% saturated.`
    case 'ineligible': return current.ineligibleReason ? `${current.ticker}: ${current.ineligibleReason}.` : `${current.ticker} is not eligible.`
    case 'healthy': return `${current.ticker} is not in the ${group.name} group.`
  }
}

export const mockApi: VigilApi = {
  getSetupStatus() {
    return { network: 'preprod', deployed: true, hasProvider: true, providerLabel: 'Demo' }
  },
  async detectWallets() {
    await wait(400)
    return world.walletsFound ? WALLETS : []
  },
  async connect(walletId) {
    await wait(900)
    const w = WALLETS.find((x) => x.id === walletId) ?? WALLETS[0]
    world.session = { ...session(world.session?.lovelace ?? WALLET_START), walletId: w.id, walletName: w.name }
    return structuredClone(world.session)
  },
  async getSession() {
    await wait(30)
    return structuredClone(world.session)
  },
  async getPendingTx() {
    await wait(30)
    return structuredClone(world.pending)
  },
  async disconnect() {
    world.session = null
  },
  getDelegation: () =>
    data<Delegation>(() => ({
      pool: world.account ? world.account.pool : world.delegationPool,
      currentEpoch: EPOCH,
      checkedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    })),
  getGroups: () => data(() => currentGroups()),
  getAccount: () => data(() => world.account),
  getActivity: () => data(() => world.activity),

  async buildTx(kind): Promise<BuiltTx> {
    await wait(700)
    if ((kind === 'withdraw' || kind === 'close') && world.account) {
      const q = kind === 'withdraw'
        ? withdrawQuote(world.account, NETWORK_FEE[kind])
        : closeQuote(world.account, NETWORK_FEE[kind])
      return {
        networkFeeLovelace: NETWORK_FEE[kind],
        vigilFeeLovelace: q.feeLovelace,
        withdrawnLovelace: world.account.rewardsLovelace,
      }
    }
    return { networkFeeLovelace: NETWORK_FEE[kind] }
  },
  open: (groupId, poolId) =>
    sign(() => {
      const s = world.session
      const group = currentGroups().find((g) => g.id === groupId) ?? GROUPS[0]
      if (!s) return
      const current = world.delegationPool
      const target = group.pools.find((p) => p.id === poolId) ?? group.pools[0]
      const advice: Advice = current?.id === target.id
        ? stayAdvice(target)
        : { action: 'move', to: target, epoch: EPOCH, reason: current ? reasonToLeave(current, group) : 'This wallet was not delegated.' }
      s.lovelace -= DEPOSIT_LOVELACE + NETWORK_FEE.open
      world.account = makeAccount({ lovelace: 0n, rewards: 0n, pool: target, group, advice })
      world.activity = []
    }),
  deposit: (lovelace) =>
    sign(() => {
      const { a, s } = requireAccount()
      a.lovelace += lovelace
      a.stakedLovelace += lovelace
      s.lovelace -= lovelace + NETWORK_FEE.deposit
    }),
  withdraw: () => sign(applyWithdraw),
    // In mock mode, leaving shows the wallet's own delegation state.
    reclaim: (lovelace) =>
      sign(() => {
        const { a, s } = requireAccount()
        const amount = lovelace === 'all' ? a.lovelace : lovelace
        const all = lovelace === 'all' || amount === a.lovelace
        a.lovelace -= amount
        a.stakedLovelace -= amount
        s.lovelace += all ? amount - NETWORK_FEE.reclaim : amount - NETWORK_FEE.reclaim
        if (a.status === 'closed' && a.lovelace === 0n) world.account = null
      }),
  close: () =>
    sign(() => {
      const { a, s } = requireAccount()
      s.lovelace += closeQuote(a, NETWORK_FEE.close).totalLovelace!
      world.activity = []
      if (a.lovelace === 0n) {
        world.account = null
        return
      }
      a.status = 'closed'
      a.rewardsLovelace = 0n
      a.stakedLovelace = a.lovelace
    }),
  async awaitConfirmation(txHash) {
    const tx = txs.get(txHash)
    await wait(tx?.delay ?? 3000)
    if (tx && txs.delete(txHash)) tx.apply()
    if (world.pending?.txHash === txHash) world.pending = null
  },
}

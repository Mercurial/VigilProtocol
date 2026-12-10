// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REVIEW_EXPIRED,
  TX_REJECTED,
  type Account,
  type BuiltTx,
  type BuildTxOptions,
  type Pool,
  type PoolGroup,
  type TxKind,
  type TxResult,
  type VigilApi,
  type WalletSession,
} from './api/types'
import { REVIEW_EXPIRED_MESSAGE } from './api/provider'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const POOL: Pool = {
  id: 'pool1grada0000000000000000000000000000000000000000000000',
  ticker: 'GRADA',
  name: 'GRADA Preprod Pool',
  health: 'healthy',
  saturation: 0.42,
  margin: 0.02,
  fixedCost: 170_000_000n,
  pledge: 500_000_000_000n,
  annualisedReturn: 0.0563,
  history: [{ epoch: 329, blocks: 5, activeStake: 0n, returnRate: 0.0563 / 73 }],
}

const GROUP: PoolGroup = {
  id: 'core',
  name: 'Core',
  rule: 'Curated pools.',
  pools: [POOL],
}

const SESSION: WalletSession = {
  walletId: 'lace',
  walletName: 'Lace',
  network: 'preprod',
  address: 'addr_test1qz0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  lovelace: 200_000_000n,
}

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    status: 'open',
    address: 'addr_test1yr8p30wgx9mzp9dwpv6wu3q2m43fd4x9cxkksza8c9jhvyzwj9wxc3ah2hkd3y202ac3w5rwz5e3yd5dleafsg0smehwgl9r8f',
    group: GROUP,
    pool: POOL,
    lovelace: 10_000_000n,
    stakedLovelace: 18_000_000n,
    rewardsLovelace: 8_000_000n,
    feeBps: 500,
    minFeeLovelace: 1_140_000n,
    depositLovelace: 2_000_000n,
    operatorPaused: false,
    advice: { action: 'stay', epoch: 330, reason: 'GRADA is healthy.' },
    currentEpoch: 330,
    rewardHistory: [],
    ...overrides,
  }
}

const mockApi = vi.hoisted(() => {
  const impl: { current: VigilApi } = { current: null as unknown as VigilApi }
  const proxy: VigilApi = {
    getSetupStatus: () => impl.current.getSetupStatus(),
    detectWallets: () => impl.current.detectWallets(),
    connect: (id) => impl.current.connect(id),
    getSession: () => impl.current.getSession(),
    getPendingTx: () => impl.current.getPendingTx(),
    disconnect: () => impl.current.disconnect(),
    getDelegation: (s) => impl.current.getDelegation(s),
    getGroups: () => impl.current.getGroups(),
    getAccount: (s) => impl.current.getAccount(s),
    getActivity: (s) => impl.current.getActivity(s),
    buildTx: (k, o) => impl.current.buildTx(k, o),
    open: (g, p) => impl.current.open(g, p),
    deposit: (l) => impl.current.deposit(l),
    withdraw: () => impl.current.withdraw(),
    reclaim: (l) => impl.current.reclaim(l),
    close: () => impl.current.close(),
    awaitConfirmation: (h) => impl.current.awaitConfirmation(h),
    invalidateCache: () => impl.current.invalidateCache?.(),
  }
  return { impl, proxy }
})

vi.mock('./api', () => ({
  api: mockApi.proxy,
  appMode: 'live',
}))

import AppShell from './AppShell'
import { TxDialog } from './dialogs'

function makeFakeApi(overrides: Partial<VigilApi> = {}): VigilApi {
  return {
    getSetupStatus: () => ({ network: 'preprod', deployed: true, hasProvider: true, providerLabel: 'Koios' }),
    detectWallets: vi.fn(async () => [{ id: 'lace', name: 'Lace' }]),
    connect: vi.fn(async () => SESSION),
    getSession: vi.fn(async () => SESSION),
    getPendingTx: vi.fn(async () => null),
    disconnect: vi.fn(async () => {}),
    getDelegation: vi.fn(async () => ({ pool: POOL, currentEpoch: 330, checkedAt: new Date().toISOString() })),
    getGroups: vi.fn(async () => [GROUP]),
    getAccount: vi.fn(async () => makeAccount()),
    getActivity: vi.fn(async () => []),
    buildTx: vi.fn(async (): Promise<BuiltTx> => ({
      networkFeeLovelace: 280_000n,
      vigilFeeLovelace: 1_140_000n,
      withdrawnLovelace: 8_000_000n,
    })),
    open: vi.fn(async (): Promise<TxResult> => ({ txHash: 'aa'.repeat(32) })),
    deposit: vi.fn(async (): Promise<TxResult> => ({ txHash: 'bb'.repeat(32) })),
    withdraw: vi.fn(async (): Promise<TxResult> => ({ txHash: 'cc'.repeat(32) })),
    reclaim: vi.fn(async (): Promise<TxResult> => ({ txHash: 'dd'.repeat(32) })),
    close: vi.fn(async (): Promise<TxResult> => ({ txHash: 'ee'.repeat(32) })),
    awaitConfirmation: vi.fn(async () => {}),
    invalidateCache: vi.fn(),
    ...overrides,
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function primaryBtn(root: HTMLElement): HTMLButtonElement {
  const btn = root.querySelector<HTMLButtonElement>('.dialog-foot button.btn-primary')
  if (!btn) throw new Error('Primary button not found in dialog footer')
  return btn
}

describe('TxDialog and AppShell DOM wiring (happy-dom)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    window.history.replaceState(null, '', '/app')
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('disables confirm until build resolves, and disables again after wallet decline until rebuild completes', async () => {
    const b1 = deferred<BuiltTx>()
    const b2 = deferred<BuiltTx>()
    const builds = [b1, b2]
    const buildTx = vi.fn(() => builds.shift()!.promise)
    const withdraw = vi.fn(async () => {
      const e = new Error('The user declined to sign.')
      e.name = TX_REJECTED
      throw e
    })
    mockApi.impl.current = makeFakeApi({ buildTx, withdraw })
    const account = makeAccount()

    await act(async () => {
      root.render(
        <TxDialog
          kind="withdraw"
          ctx={{ session: SESSION, account }}
          liveAccount={account}
          confirmed={new Set()}
          onSubmitted={() => {}}
          onClose={() => {}}
          onNext={() => {}}
        />,
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    // Mutation 1: confirm button must be disabled while initial build is in flight.
    expect(buildTx).toHaveBeenCalledTimes(1)
    expect(primaryBtn(container).disabled).toBe(true)

    await act(async () => {
      b1.resolve({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)

    // Mutation 2: wallet decline must dispatch submit_rejected, show notice, and disable button until rebuild finishes.
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(container.textContent).toContain('You declined in your wallet')
    expect(buildTx).toHaveBeenCalledTimes(2)
    expect(primaryBtn(container).disabled).toBe(true)

    await act(async () => {
      b2.resolve({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)
  })

  it('clears prior build on build_started when editing an amount and returning to the original value', async () => {
    const b1 = deferred<BuiltTx>()
    const b2 = deferred<BuiltTx>()
    const builds = [b1, b2]
    const buildTx = vi.fn(() => builds.shift()!.promise)
    mockApi.impl.current = makeFakeApi({ buildTx })
    const account = makeAccount()

    await act(async () => {
      root.render(
        <TxDialog
          kind="deposit"
          ctx={{ session: SESSION, account }}
          liveAccount={account}
          confirmed={new Set()}
          onSubmitted={() => {}}
          onClose={() => {}}
          onNext={() => {}}
        />,
      )
    })

    const input = container.querySelector<HTMLInputElement>('input#amount')!
    await act(async () => {
      setInputValue(input, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      b1.resolve({ networkFeeLovelace: 168_141n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)

    // Mutation 3: edit to 20 (triggers build_started which clears prior build), then immediately back to 10.
    // Without build_started, state.build still matches reqKey("10") and leaves the button enabled during rebuild.
    await act(async () => {
      setInputValue(input, '20')
    })
    await act(async () => {
      setInputValue(input, '10')
    })
    expect(primaryBtn(container).disabled).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(primaryBtn(container).disabled).toBe(true)
    await act(async () => {
      b2.resolve({ networkFeeLovelace: 168_141n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)
  })

  it('rebuilds and disables confirm when liveAccount values change in review', async () => {
    const b1 = deferred<BuiltTx>()
    const b2 = deferred<BuiltTx>()
    const builds = [b1, b2]
    const buildTx = vi.fn(() => builds.shift()!.promise)
    mockApi.impl.current = makeFakeApi({ buildTx })
    const acc8 = makeAccount({ rewardsLovelace: 8_000_000n })

    await act(async () => {
      root.render(
        <TxDialog
          kind="withdraw"
          ctx={{ session: SESSION, account: acc8 }}
          liveAccount={acc8}
          confirmed={new Set()}
          onSubmitted={() => {}}
          onClose={() => {}}
          onNext={() => {}}
        />,
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      b1.resolve({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)

    // Mutation 4: updating liveAccount rewards must change reqKey, disable confirm, and trigger a fresh build.
    const acc50 = makeAccount({ rewardsLovelace: 50_000_000n })
    await act(async () => {
      root.render(
        <TxDialog
          kind="withdraw"
          ctx={{ session: SESSION, account: acc8 }}
          liveAccount={acc50}
          confirmed={new Set()}
          onSubmitted={() => {}}
          onClose={() => {}}
          onNext={() => {}}
        />,
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(buildTx).toHaveBeenCalledTimes(2)
    expect(primaryBtn(container).disabled).toBe(true)

    await act(async () => {
      b2.resolve({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 2_500_000n, withdrawnLovelace: 50_000_000n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)
  })

  it('sends "all" for both buildTx and reclaim when the user chooses Everything', async () => {
    const buildTx = vi.fn(async (_k: TxKind, _o?: bigint | BuildTxOptions): Promise<BuiltTx> => ({
      networkFeeLovelace: 166_865n,
    }))
    const reclaim = vi.fn(async (): Promise<TxResult> => ({ txHash: 'dd'.repeat(32) }))
    mockApi.impl.current = makeFakeApi({ buildTx, reclaim })
    const account = makeAccount({ lovelace: 10_000_000n })

    await act(async () => {
      root.render(
        <TxDialog
          kind="reclaim"
          ctx={{ session: SESSION, account }}
          liveAccount={account}
          confirmed={new Set()}
          onSubmitted={() => {}}
          onClose={() => {}}
          onNext={() => {}}
        />,
      )
    })

    // Mutation 5: clicking "Everything" must pass 'all' to both buildTx and reclaim (never 10_000_000n).
    const chip = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Everything')!
    await act(async () => {
      chip.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(buildTx).toHaveBeenCalledWith('reclaim', { lovelace: 'all' })
    expect(primaryBtn(container).disabled).toBe(false)

    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    expect(reclaim).toHaveBeenCalledWith('all')
  })

  it('calls onRefreshAccount and keeps confirm disabled until refresh and rebuild complete after review-expired', async () => {
    const b1 = deferred<BuiltTx>()
    const b2 = deferred<BuiltTx>()
    const builds = [b1, b2]
    const buildTx = vi.fn(() => builds.shift()!.promise)
    const refreshGate = deferred<void>()
    const onRefreshAccount = vi.fn(() => refreshGate.promise)
    const withdraw = vi.fn(async () => {
      const e = new Error(REVIEW_EXPIRED_MESSAGE)
      e.name = REVIEW_EXPIRED
      throw e
    })
    mockApi.impl.current = makeFakeApi({ buildTx, withdraw })
    const account = makeAccount()

    await act(async () => {
      root.render(
        <TxDialog
          kind="withdraw"
          ctx={{ session: SESSION, account }}
          liveAccount={account}
          confirmed={new Set()}
          onSubmitted={() => {}}
          onRefreshAccount={onRefreshAccount}
          onClose={() => {}}
          onNext={() => {}}
        />,
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      b1.resolve({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n })
      await Promise.resolve()
    })

    // Mutation 6: ReviewExpired must invoke onRefreshAccount and wait before rebuilding / re-enabling.
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    expect(onRefreshAccount).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain(REVIEW_EXPIRED_MESSAGE)
    expect(primaryBtn(container).disabled).toBe(true)
    expect(buildTx).toHaveBeenCalledTimes(1) // must not rebuild before refresh finishes

    await act(async () => {
      refreshGate.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(buildTx).toHaveBeenCalledTimes(2)
    expect(primaryBtn(container).disabled).toBe(true)

    await act(async () => {
      b2.resolve({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)
  })

  it('wires AppShell onRefreshAccount into TxDialog so review-expired invalidates cache and refreshes the account', async () => {
    const invalidateCache = vi.fn()
    const getAccount = vi.fn(async () => makeAccount())
    const withdraw = vi.fn(async () => {
      const e = new Error(REVIEW_EXPIRED_MESSAGE)
      e.name = REVIEW_EXPIRED
      throw e
    })
    mockApi.impl.current = makeFakeApi({ invalidateCache, getAccount, withdraw })

    await act(async () => {
      root.render(<AppShell />)
    })
    // Flush initial session + account load promises.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(getAccount).toHaveBeenCalledTimes(1)

    // Open the real Withdraw dialog from Overview.
    const withdrawBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Withdraw')!
    await act(async () => {
      withdrawBtn.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(primaryBtn(container).disabled).toBe(false)

    // Mutation 7: clicking Withdraw rewards when API throws ReviewExpired must trigger AppShell's refresh handler.
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(invalidateCache).toHaveBeenCalledTimes(1)
    expect(getAccount).toHaveBeenCalledTimes(2)
  })
})

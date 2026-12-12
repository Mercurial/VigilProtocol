// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSubmitUncertainError,
  DEVNET_OPEN_REVIEW_EXPIRED,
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
import { DEVNET_UNREACHABLE_MESSAGE, FUNDS_CHANGED_MESSAGE, loadStoredProvider, PROVIDER_STORAGE_KEY, REVIEW_EXPIRED_MESSAGE } from './api/provider'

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
    getSession: (opts) => impl.current.getSession(opts),
    getPendingTx: () => impl.current.getPendingTx(),
    disconnect: () => impl.current.disconnect(),
    getDelegation: (s) => impl.current.getDelegation(s),
    getGroups: () => impl.current.getGroups(),
    getAccount: (s) => impl.current.getAccount(s),
    getActivity: (s) => impl.current.getActivity(s),
    buildTx: (k, o) => impl.current.buildTx(k, o),
    open: (g, p) => impl.current.open(g, p),
    deposit: (l, target) => impl.current.deposit(l, target),
    withdraw: () => impl.current.withdraw(),
    reclaim: (l, reviewed) => reviewed ? impl.current.reclaim(l, reviewed) : impl.current.reclaim(l),
    close: () => impl.current.close(),
    awaitConfirmation: (h) => impl.current.awaitConfirmation(h),
    isTxConfirmed: (h) => impl.current.isTxConfirmed?.(h) ?? Promise.resolve(false),
    invalidateCache: () => impl.current.invalidateCache?.(),
  }
  return { impl, proxy }
})

vi.mock('./api', () => ({
  api: mockApi.proxy,
}))

import AppShell from './AppShell'
import { ConnectDialog, ProviderDialog, TxDialog } from './dialogs'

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
    isTxConfirmed: vi.fn(async () => false),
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

  it('keeps the deposit receipt outside Details and shows the minimum note only below the threshold', async () => {
    mockApi.impl.current = makeFakeApi()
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

    const input = container.querySelector<HTMLInputElement>('#amount')!
    const details = container.querySelector<HTMLDetailsElement>('details.tx-details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('Details')
    expect(details.previousElementSibling?.classList.contains('receipt')).toBe(true)
    expect(details.textContent).toContain('Where it goes')
    expect(container.querySelector('.dialog-note')).toBeNull()

    await act(async () => {
      setInputValue(input, '10')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(container.querySelector('.dialog-note')?.textContent).toMatch(/Below .* ADA, Vigil does not move the account\./)
    expect(details.previousElementSibling?.textContent).toContain('Network fee')
    expect(details.previousElementSibling?.textContent).toContain('In your account')
    expect(primaryBtn(container).textContent).toBe('Deposit 10 ADA')

    await act(async () => {
      setInputValue(input, '190')
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(container.querySelector('.dialog-note')).toBeNull()

    await act(async () => setInputValue(input, 'no'))
    expect(container.querySelector('#amount-error')?.textContent).toBe('Enter an amount, for example 250.5.')
    expect(primaryBtn(container).disabled).toBe(true)
  })

  it.each([
    [0n, 'No rewards yet', 'The first arrive 3 to 4 epochs after a deposit.'],
    [1_000_000n, 'Nothing would arrive', 'The fees are larger than these rewards.'],
  ])('leaves fees in the receipt when %s rewards cannot be withdrawn', async (rewardsLovelace, title, body) => {
    const account = makeAccount({ rewardsLovelace })
    const buildTx = vi.fn(async () => ({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: rewardsLovelace }))
    mockApi.impl.current = makeFakeApi({ buildTx })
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
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    expect(container.querySelector('.receipt')?.textContent).toContain('Network fee')
    expect(container.querySelector('.notice')?.textContent).toContain(title)
    expect(container.querySelector('.notice')?.textContent).toContain(body)
    if (rewardsLovelace > 0n) {
      expect(container.querySelector('.receipt-total dt')?.textContent).toBe('Net to your wallet')
      expect(container.querySelector('.receipt-total dd')?.textContent).toBe('−0.420000 ADA')
      expect(container.querySelector('.receipt-total .ada-sign')?.textContent).toBe('−')
    }
    const details = container.querySelector<HTMLDetailsElement>('details.tx-details')
    expect(details?.open).toBe(false)
    expect(details?.textContent).toContain('5% of withdrawn rewards. Never below 1.140000 ADA, the smallest payment Cardano allows.')
    expect(primaryBtn(container).disabled).toBe(true)
  })

  it.each([false, true])('describes signing accurately for built-in wallet = %s', async (builtIn) => {
    const session = builtIn ? { ...SESSION, walletId: 'vigil-devnet', walletName: 'Devnet wallet' } : SESSION
    const gate = deferred<TxResult>()
    mockApi.impl.current = makeFakeApi({ withdraw: () => gate.promise })
    await act(async () => {
      root.render(<TxDialog kind="withdraw" ctx={{ session, account: makeAccount() }}
        confirmed={new Set()} onSubmitted={() => {}} onClose={() => {}} onNext={() => {}} />)
    })
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(primaryBtn(container).nextElementSibling?.textContent ?? '').toBe(builtIn ? 'Devnet wallet signs without a prompt.' : '')
    await act(async () => primaryBtn(container).click())
    expect(container.textContent).toContain(builtIn ? 'Signing with Devnet wallet' : 'Confirm in Lace')
    expect(container.textContent?.includes('Nothing is sent until you approve.')).toBe(!builtIn)
    expect(primaryBtn(container).textContent).toBe(builtIn ? 'Signing' : 'Waiting for Lace')
    await act(async () => gate.resolve({ txHash: 'cc'.repeat(32) }))
  })

  it('keeps build and submit terminal instructions behind collapsed Details', async () => {
    const buildTx = vi.fn(async (): Promise<BuiltTx> => ({ networkFeeLovelace: 280_000n }))
      .mockRejectedValueOnce(new Error('On-chain blueprint is missing. Run `just build` first.'))
    mockApi.impl.current = makeFakeApi({
      buildTx,
      open: vi.fn().mockRejectedValue(new Error(DEVNET_UNREACHABLE_MESSAGE)),
    })
    await act(async () => {
      root.render(<TxDialog kind="open" ctx={{ session: SESSION, account: null, group: GROUP, startPool: POOL, feeBps: 475 }}
        confirmed={new Set()} onSubmitted={() => {}} onClose={() => {}} onNext={() => {}} />)
    })
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(container.textContent).toContain('Vigil fee: 4.75% of the rewards you withdraw. A minimum applies.')
    expect(container.textContent).toContain("A group's pools can change, after a delay.")
    const notice = () => container.querySelector('.notice')!
    const buildRetry = notice().querySelector<HTMLButtonElement>('button')!
    expect(buildRetry.textContent).toBe('Try again')
    expect(notice().textContent).toContain('On-chain blueprint is missing.')
    expect(notice().textContent).not.toContain('just build')
    const buildDetails = notice().nextElementSibling as HTMLDetailsElement
    expect(buildDetails.classList.contains('tx-details')).toBe(true)
    expect(buildDetails.open).toBe(false)
    expect(buildDetails.textContent).toContain('Run `just build` first.')
    await act(async () => buildRetry.click())
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(primaryBtn(container).disabled).toBe(false)
    await act(async () => primaryBtn(container).click())
    expect(notice().textContent).toContain('The devnet is not answering. Your ADA is not affected.')
    expect(notice().textContent).not.toContain('just dev')
    const submitDetails = notice().nextElementSibling as HTMLDetailsElement
    expect(submitDetails.classList.contains('tx-details')).toBe(true)
    expect(submitDetails.open).toBe(false)
    expect(submitDetails.textContent).toContain('Start it with `just dev`, then try again.')
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(primaryBtn(container).disabled).toBe(false)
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
    expect(container.textContent).toContain('Declined in your wallet')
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

  it('sends "all" for both buildTx and reclaim when the user chooses Max', async () => {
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

    // Mutation 5: clicking "Max" must pass 'all' to both buildTx and reclaim (never 10_000_000n).
    const chip = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Max')!
    await act(async () => {
      chip.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(buildTx).toHaveBeenCalledWith('reclaim', { lovelace: 'all' })
    expect(container.querySelector('.receipt')?.textContent).toContain('Network fee, from this withdrawal')
    expect(container.querySelector('.tx-details-content')?.textContent).toBe('Account stays open. Rewards remain.')
    expect(primaryBtn(container).disabled).toBe(false)

    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    expect(reclaim).toHaveBeenCalledWith('all')
  })

  it.each([
    [15_000_000n, '15', '14.720000'],
    [6_000_000n, '6', '5.720000'],
  ])('requires a fresh Max review when the balance changes to %s', async (gross, shown, net) => {
    const account = makeAccount()
    const txHash = 'dd'.repeat(32)
    let reviewGross = 12_000_000n // The build already sees more than the displayed account snapshot.
    const buildTx = vi.fn(async () => ({ networkFeeLovelace: 280_000n,
      reclaimAmounts: { grossLovelace: reviewGross, netLovelace: reviewGross - 280_000n } }))
    const reclaim = vi.fn(async () => ({ txHash })).mockRejectedValueOnce(
      Object.assign(new Error('Your balance changed. Review the new amount.'), { name: REVIEW_EXPIRED }),
    )
    const onRefreshAccount = vi.fn(async () => { reviewGross = gross })
    const onSubmitted = vi.fn()
    mockApi.impl.current = makeFakeApi({ buildTx, reclaim })
    const render = (confirmed: ReadonlySet<string>) => root.render(<TxDialog kind="reclaim" ctx={{ session: SESSION, account }}
      confirmed={confirmed} onSubmitted={onSubmitted} onRefreshAccount={onRefreshAccount} onClose={() => {}} onNext={() => {}} />)
    await act(async () => render(new Set()))
    await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Max')!.click())
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(primaryBtn(container).textContent).toBe('Withdraw 12 ADA')
    expect(container.querySelector('.receipt-total dd')?.textContent).toBe('11.720000 ADA')
    await act(async () => primaryBtn(container).click())
    expect(reclaim).toHaveBeenCalledWith('all', { grossLovelace: 12_000_000n, netLovelace: 11_720_000n })
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(onRefreshAccount).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Your balance changed. Review the new amount.')
    expect(primaryBtn(container).disabled).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(primaryBtn(container).textContent).toBe(`Withdraw ${shown} ADA`)
    expect(container.querySelector('.receipt-total dd')?.textContent).toBe(`${net} ADA`)
    await act(async () => primaryBtn(container).click())
    expect(onSubmitted).toHaveBeenCalledWith({ kind: 'reclaim', txHash, lovelace: gross - 280_000n })
    await act(async () => render(new Set([txHash])))
    expect(container.querySelector('.txstate')?.textContent).toContain(`Net to your wallet: ${net} ADA.`)
  })

  it('offers only Close review and does not rebuild after devnet Open eligibility expires', async () => {
    const buildTx = vi.fn(async () => ({ networkFeeLovelace: 280_000n, vigilFeeLovelace: 0n }))
    const open = vi.fn(async () => {
      const error = new Error('The reviewed pool is no longer eligible. Nothing was sent.')
      error.name = DEVNET_OPEN_REVIEW_EXPIRED
      throw error
    })
    const onRefreshAccount = vi.fn(async () => {})
    const onClose = vi.fn()
    const onSubmitted = vi.fn()
    mockApi.impl.current = makeFakeApi({ buildTx, open })

    await act(async () => {
      root.render(
        <TxDialog
          kind="open"
          ctx={{ session: SESSION, account: null, group: GROUP, startPool: POOL }}
          isDevnet
          confirmed={new Set()}
          onSubmitted={onSubmitted}
          onRefreshAccount={onRefreshAccount}
          onClose={onClose}
          onNext={() => {}}
        />,
      )
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(primaryBtn(container).disabled).toBe(false)
    await act(async () => { primaryBtn(container).click() })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    expect(open).toHaveBeenCalledWith(GROUP.id, POOL.id)
    expect(onRefreshAccount).toHaveBeenCalledTimes(1)
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(buildTx).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Open review expired')
    expect(primaryBtn(container).textContent).toBe('Close review')
    await act(async () => { primaryBtn(container).click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('confirms the net change of a partial principal withdrawal without an extra disclosure', async () => {
    const txHash = 'dd'.repeat(32)
    const reclaim = vi.fn(async () => ({ txHash }))
    const onSubmitted = vi.fn()
    const account = makeAccount()
    mockApi.impl.current = makeFakeApi({ reclaim })
    const render = (confirmed: ReadonlySet<string>) => root.render(
      <TxDialog kind="reclaim" ctx={{ session: SESSION, account }}
        confirmed={confirmed} onSubmitted={onSubmitted} onClose={() => {}} onNext={() => {}} />,
    )
    await act(async () => render(new Set()))
    await act(async () => setInputValue(container.querySelector<HTMLInputElement>('#amount')!, '4'))
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(container.querySelector('.receipt')?.textContent).toContain('Network fee, from your wallet')
    expect(container.querySelector('.receipt-total dd')?.textContent).toBe('3.720000 ADA')
    expect(container.querySelector('details.tx-details')).toBeNull()
    await act(async () => primaryBtn(container).click())
    expect(reclaim).toHaveBeenCalledExactlyOnceWith(4_000_000n)
    expect(onSubmitted).toHaveBeenCalledWith({ kind: 'reclaim', txHash, lovelace: 3_720_000n })
    await act(async () => render(new Set([txHash])))
    expect(container.querySelector('.txstate')?.textContent).toContain('Net to your wallet: 3.720000 ADA.')
  })

  it('explains that the wallet signs alone for a closed account withdrawal', async () => {
    mockApi.impl.current = makeFakeApi()
    const account = makeAccount({ status: 'closed' })
    await act(async () => {
      root.render(<TxDialog kind="reclaim" ctx={{ session: SESSION, account }}
        confirmed={new Set()} onSubmitted={() => {}} onClose={() => {}} onNext={() => {}} />)
    })
    expect(container.querySelector('.tx-details-content')?.textContent).toBe('Your wallet signs alone.')
  })

  it.each([0n, 10_000_000n])('shows the close consequence beside the receipt only with %s lovelace left', async (lovelace) => {
    mockApi.impl.current = makeFakeApi()
    const account = makeAccount({ lovelace })
    await act(async () => {
      root.render(<TxDialog kind="close" ctx={{ session: SESSION, account }}
        confirmed={new Set()} onSubmitted={() => {}} onClose={() => {}} onNext={() => {}} />)
    })
    const receipt = container.querySelector('.receipt')!
    expect(receipt.querySelector('.receipt-after dt')?.textContent).toBe('Stays at your account address')
    if (lovelace > 0n) expect(receipt.nextElementSibling?.textContent).toBe('This ADA stops earning. Withdraw it next.')
    else expect(container.textContent).not.toContain('This ADA stops earning. Withdraw it next.')
    expect(container.querySelector('.tx-details-content')?.textContent).toBe('Vigil stops managing your stake.')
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
    expect(container.textContent).toContain('The figures were out of date. Nothing was sent.')
    expect(container.textContent).toContain('Check the new amounts.')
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

  it('holds the confirmed deposit handoff until the newly opened account is visible', async () => {
    const openHash = '11'.repeat(32)
    let account: Account | null = null
    mockApi.impl.current = makeFakeApi({
      getAccount: vi.fn(async () => account),
      open: vi.fn(async () => ({ txHash: openHash })),
      awaitConfirmation: vi.fn(async () => {}),
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    // Start opening an account from the no-account Overview screen.
    const openBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.trim() === 'Open account',
    )!
    await act(async () => {
      openBtn.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(primaryBtn(container).disabled).toBe(false)

    // Submit and confirm open; getAccount still returns null (simulating a lagging provider refresh).
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(container.textContent).toContain('Your Vigil account is open')

    // A lagging provider must neither drop the next step nor allow a deposit without an account.
    expect(primaryBtn(container).textContent?.trim()).toBe('Deposit ADA')
    await act(async () => primaryBtn(container).click())
    expect(container.querySelector('.dialog')?.textContent).toContain('Your Vigil account is open')
    expect(container.querySelector('.dialog')?.textContent).toContain('Your new account is not visible yet.')
    expect(container.querySelector('.dialog #amount')).toBeNull()
    expect(primaryBtn(container).textContent?.trim()).toBe('Try again')
    expect(primaryBtn(container).disabled).toBe(false)
    const cancel = [...container.querySelectorAll<HTMLButtonElement>('.dialog-foot button')]
      .find((button) => button.textContent?.trim() === 'Not now')
    expect(cancel?.disabled).toBe(false)
    expect(mockApi.impl.current.buildTx).toHaveBeenCalledExactlyOnceWith('open', { groupId: GROUP.id, poolId: POOL.id })
    expect(mockApi.impl.current.deposit).not.toHaveBeenCalled()

    account = makeAccount()
    await act(async () => primaryBtn(container).click())
    expect(mockApi.impl.current.invalidateCache).toHaveBeenCalledTimes(1)
    const amount = container.querySelector<HTMLInputElement>('.dialog #amount')
    expect(amount?.value).toBe('')
    expect(primaryBtn(container).disabled).toBe(true)
    expect(mockApi.impl.current.buildTx).toHaveBeenCalledTimes(1)
    expect(mockApi.impl.current.deposit).not.toHaveBeenCalled()

    // Only explicit amount entry builds a quote, and it is bound to the recovered account.
    await act(async () => setInputValue(amount!, '10'))
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(mockApi.impl.current.buildTx).toHaveBeenNthCalledWith(2, 'deposit', {
      lovelace: 10_000_000n,
      depositTarget: { walletId: SESSION.walletId, network: SESSION.network, address: SESSION.address, accountAddress: account.address },
    })
    expect(primaryBtn(container).disabled).toBe(false)
    expect(mockApi.impl.current.deposit).not.toHaveBeenCalled()
  })

  it('keeps an ordinary Deposit bound to its displayed wallet and account after a wallet mismatch', async () => {
    const api = makeFakeApi()
    mockApi.impl.current = api
    const target = { walletId: SESSION.walletId, network: SESSION.network, address: SESSION.address, accountAddress: makeAccount().address }
    const mismatch = Object.assign(new Error('Your wallet changed. Close this review.'), { name: REVIEW_EXPIRED })
    vi.mocked(api.deposit).mockRejectedValueOnce(mismatch)
    await act(async () => root.render(<AppShell />))
    const start = async () => {
      const deposit = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
      await act(async () => deposit.click())
      await act(async () => setInputValue(container.querySelector<HTMLInputElement>('#amount')!, '10'))
      await act(async () => vi.advanceTimersByTimeAsync(350))
      expect(api.buildTx).toHaveBeenLastCalledWith('deposit', { lovelace: 10_000_000n, depositTarget: target })
    }
    await start()
    await act(async () => primaryBtn(container).click())
    expect(api.deposit).toHaveBeenCalledExactlyOnceWith(10_000_000n, target)
    expect(primaryBtn(container).textContent).toBe('Close review')
    await act(async () => primaryBtn(container).click())
    vi.mocked(api.buildTx).mockRejectedValueOnce(mismatch)
    await start()
    expect(api.buildTx).toHaveBeenCalledTimes(2)
    expect(primaryBtn(container).disabled).toBe(true)
    expect(api.deposit).toHaveBeenCalledTimes(1)
    expect(api.connect).not.toHaveBeenCalled()
  })

  it('awaits session and account refresh before Confirmed and falls through after the 15s deadline (kills B5)', async () => {
    // Part 1: getSession resolves promptly, but getAccount (inside refresh(s, true)) is still in flight ->
    // Confirmed must wait until refresh(s, true) finishes (kills `void refresh(s, true)`).
    let accountCalls = 0
    const accountRefreshGate = deferred<Account | null>()
    const getAccount = vi.fn(() => {
      accountCalls++
      return accountCalls === 1 ? Promise.resolve(makeAccount()) : accountRefreshGate.promise
    })
    mockApi.impl.current = makeFakeApi({
      getAccount,
      withdraw: vi.fn(async () => ({ txHash: '21'.repeat(32) })),
      awaitConfirmation: vi.fn(async () => {}),
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    const withdrawBtn1 = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Withdraw')!
    await act(async () => {
      withdrawBtn1.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(accountCalls).toBe(2)
    expect(container.textContent).toContain('Waiting for the network')
    expect(container.textContent).toContain('You can close this. The transaction carries on.')
    expect(container.textContent).not.toContain('Rewards withdrawn')

    await act(async () => {
      accountRefreshGate.resolve(makeAccount({ rewardsLovelace: 0n }))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(container.textContent).toContain('Rewards withdrawn')

    // Part 2: getSession hangs forever -> falls through to Confirmed at the 15s deadline with what is known.
    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    let sessionCalls = 0
    const hungSession = new Promise<WalletSession | null>(() => {})
    const getSession = vi.fn(() => {
      sessionCalls++
      return sessionCalls === 1 ? Promise.resolve(SESSION) : hungSession
    })
    mockApi.impl.current = makeFakeApi({
      getSession,
      withdraw: vi.fn(async () => ({ txHash: '22'.repeat(32) })),
      awaitConfirmation: vi.fn(async () => {}),
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    const withdrawBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Withdraw')!
    await act(async () => {
      withdrawBtn.click()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999)
    })

    // Still waiting for refresh before 15s (kills skipping getSession await).
    expect(container.textContent).toContain('Waiting for the network')
    expect(container.textContent).toContain('You can close this. The transaction carries on.')
    expect(container.textContent).not.toContain('Rewards withdrawn')

    // At 15s deadline, marks Confirmed with what is known rather than hanging forever.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Rewards withdrawn')
  })

  it('shows the unknown notice without "not affected", keeps Confirm disabled during lookup, and reaches Confirmed when found (kills W10, W11)', async () => {
    const txHash = '33'.repeat(32)
    const confirmGate = deferred<void>()
    const buildTx = vi.fn(async (): Promise<BuiltTx> => ({ networkFeeLovelace: 168_141n }))
    const deposit = vi.fn(async () => {
      throw createSubmitUncertainError(txHash, `The transaction may have been sent (hash ${txHash}).`)
    })
    mockApi.impl.current = makeFakeApi({
      buildTx,
      deposit,
      awaitConfirmation: vi.fn(() => confirmGate.promise),
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    const depBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    await act(async () => {
      depBtn.click()
    })
    const input = container.querySelector<HTMLInputElement>('input#amount')!
    await act(async () => {
      setInputValue(input, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(buildTx).toHaveBeenCalledTimes(1)
    expect(primaryBtn(container).disabled).toBe(false)

    // Submit -> Unknown outcome: must show "may have been sent" with hash link, NOT plain error or "Your ADA is not affected".
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(container.textContent).toContain('The transaction may have been sent')
    expect(container.textContent).not.toContain('The transaction could not be sent')
    expect(container.textContent).not.toMatch(/nothing was sent/i)
    expect(container.textContent).not.toContain('Your ADA is not affected')
    expect(container.querySelector(`a[href*="${txHash}"]`)).not.toBeNull()
    expect(primaryBtn(container).disabled).toBe(true)
    expect(buildTx).toHaveBeenCalledTimes(1) // no rebuild while checking

    // Transaction lands on chain -> ends Confirmed with a single signature / deposit call.
    await act(async () => {
      confirmGate.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(container.textContent).toContain('Deposit confirmed')
    expect(deposit).toHaveBeenCalledTimes(1)
  })

  it('shows uncertain transaction hashes without public explorer links on devnet', async () => {
    const txHash = '44'.repeat(32)
    mockApi.impl.current = makeFakeApi({ withdraw: vi.fn().mockRejectedValue(createSubmitUncertainError(txHash, 'Not sure')) })
    const ctx = { session: SESSION, account: makeAccount() }
    const onSubmitted = vi.fn()
    const render = (timedOut = new Set<string>()) => root.render(<TxDialog kind="withdraw" ctx={ctx} isDevnet
      timedOut={timedOut} confirmed={new Set()} onSubmitted={onSubmitted} onClose={() => {}} onNext={() => {}} />)
    await act(async () => render())
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await act(async () => primaryBtn(container).click())
    expect(container.querySelector('.notice .mono')).not.toBeNull()
    expect(container.querySelector('.notice a')).toBeNull()
    await act(async () => render(new Set([txHash])))
    expect(container.textContent).toContain('It may still arrive. Wait before signing again.')
    expect(container.querySelector('.notice .mono')).not.toBeNull()
    expect(container.querySelector('.notice a')).toBeNull()
  })

  it('keeps Confirm disabled during unknown wait, re-enables only after not-found timeout and rebuild, and confirms instead if found on rebuild', async () => {
    // Sub-case A: unknown -> wait times out -> isTxConfirmed is false -> rebuilds and re-enables Confirm with no 2nd submit.
    const txHashA = '44'.repeat(32)
    const confirmGateA = deferred<void>()
    const b1 = deferred<BuiltTx>()
    const b2 = deferred<BuiltTx>()
    const buildsA = [b1, b2]
    const buildTxA = vi.fn(() => buildsA.shift()!.promise)
    const depositA = vi.fn(async () => {
      throw createSubmitUncertainError(txHashA, `The transaction may have been sent (hash ${txHashA}).`)
    })
    const isTxConfirmedA = vi.fn(async () => false)
    mockApi.impl.current = makeFakeApi({
      buildTx: buildTxA,
      deposit: depositA,
      awaitConfirmation: vi.fn(() => confirmGateA.promise),
      isTxConfirmed: isTxConfirmedA,
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const depBtnA = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    await act(async () => {
      depBtnA.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      b1.resolve({ networkFeeLovelace: 168_141n })
      await Promise.resolve()
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(true)
    expect(buildTxA).toHaveBeenCalledTimes(1)

    // Confirmation wait runs out without seeing the tx.
    await act(async () => {
      confirmGateA.reject(new Error(`Timed out waiting for transaction ${txHashA} to confirm.`))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(container.textContent).toContain('Transaction not seen on chain')
    expect(container.textContent).toContain('It may still arrive. Check the explorer before signing again.')
    expect(container.textContent).toContain('may still arrive')
    expect(container.textContent).not.toMatch(/nothing was sent/i)
    expect(container.textContent).not.toContain('Your ADA is not affected')
    expect(container.querySelector(`a[href*="${txHashA}"]`)).not.toBeNull()
    expect(isTxConfirmedA).toHaveBeenCalledWith(txHashA)
    expect(buildTxA).toHaveBeenCalledTimes(2)
    expect(primaryBtn(container).disabled).toBe(true)

    // Rebuild finishes -> Confirm comes back enabled, still only 1 signature/submit (no auto-retry).
    await act(async () => {
      b2.resolve({ networkFeeLovelace: 168_141n })
      await Promise.resolve()
    })
    expect(primaryBtn(container).disabled).toBe(false)
    expect(depositA).toHaveBeenCalledTimes(1)

    // Sub-case B: unknown -> wait times out -> on rebuild, isTxConfirmed finds the tx -> goes straight to Confirmed without building.
    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    const txHashB = '55'.repeat(32)
    const confirmGateB = deferred<void>()
    let confirmCallsB = 0
    const buildTxB = vi.fn(async (): Promise<BuiltTx> => ({ networkFeeLovelace: 168_141n }))
    const depositB = vi.fn(async () => {
      throw createSubmitUncertainError(txHashB, `The transaction may have been sent (hash ${txHashB}).`)
    })
    const isTxConfirmedB = vi.fn(async () => true)
    mockApi.impl.current = makeFakeApi({
      buildTx: buildTxB,
      deposit: depositB,
      awaitConfirmation: vi.fn(() => {
        confirmCallsB++
        return confirmCallsB === 1 ? confirmGateB.promise : Promise.resolve()
      }),
      isTxConfirmed: isTxConfirmedB,
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const depBtnB = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    await act(async () => {
      depBtnB.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      confirmGateB.reject(new Error('timed out'))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(isTxConfirmedB).toHaveBeenCalledWith(txHashB)
    expect(container.textContent).toContain('Deposit confirmed')
    expect(buildTxB).toHaveBeenCalledTimes(1)
    expect(depositB).toHaveBeenCalledTimes(1)
  })

  it('keeps the page pending banner honest when closing the dialog during an unknown wait', async () => {
    const txHash = '66'.repeat(32)
    const confirmGate = deferred<void>()
    mockApi.impl.current = makeFakeApi({
      deposit: vi.fn(async () => {
        throw createSubmitUncertainError(txHash, `The transaction may have been sent (hash ${txHash}).`)
      }),
      awaitConfirmation: vi.fn(() => confirmGate.promise),
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const depBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    await act(async () => {
      depBtn.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })

    const closeBtn = container.querySelector<HTMLButtonElement>('.dialog-head button')!
    await act(async () => {
      closeBtn.click()
    })
    expect(container.querySelector('.dialog')).toBeNull()
    expect(container.textContent).toContain('Deposit may have been sent')
    expect(container.textContent).not.toContain('Deposit submitted')
    expect(container.querySelector(`a[href*="${txHash}"]`)).not.toBeNull()
    const overviewDeposit = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    expect(overviewDeposit.disabled).toBe(true)
  })

  it('performs a final lookup when a closed-dialog wait times out, confirming if landed or re-enabling the page if not (Item 2, A1)', async () => {
    // Sub-case A: dialog closed during wait -> timeout fires -> final isTxConfirmed returns true -> confirms and refreshes.
    const txHashFound = '71'.repeat(32)
    const confirmGateFound = deferred<void>()
    const isTxConfirmedFound = vi.fn(async () => true)
    const getAccountFound = vi.fn(async () => makeAccount())
    mockApi.impl.current = makeFakeApi({
      getAccount: getAccountFound,
      deposit: vi.fn(async () => {
        throw createSubmitUncertainError(txHashFound, `The transaction may have been sent (hash ${txHashFound}).`)
      }),
      awaitConfirmation: vi.fn(() => confirmGateFound.promise),
      isTxConfirmed: isTxConfirmedFound,
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(getAccountFound).toHaveBeenCalledTimes(1)

    await act(async () => {
      ;[...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.dialog-head button')!.click()
    })
    expect([...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.disabled).toBe(
      true,
    )

    // 180s timeout fires while dialog is closed -> isTxConfirmed finds tx -> refreshes account, shows Confirmed toast, re-enables page.
    await act(async () => {
      confirmGateFound.reject(new Error(`Timed out waiting for transaction ${txHashFound} to confirm.`))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(isTxConfirmedFound).toHaveBeenCalledWith(txHashFound)
    expect(getAccountFound).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain('Deposit confirmed')
    expect(container.textContent).not.toContain('was not seen on chain')
    expect([...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.disabled).toBe(
      false,
    )

    // Sub-case B: dialog closed during wait -> timeout fires -> final isTxConfirmed returns false ->
    //             pending banner clears, toast warns not seen, and page buttons become usable again (kills A1).
    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    const txHashMissing = '72'.repeat(32)
    const confirmGateMissing = deferred<void>()
    const isTxConfirmedMissing = vi.fn(async () => false)
    mockApi.impl.current = makeFakeApi({
      deposit: vi.fn(async () => {
        throw createSubmitUncertainError(txHashMissing, `The transaction may have been sent (hash ${txHashMissing}).`)
      }),
      awaitConfirmation: vi.fn(() => confirmGateMissing.promise),
      isTxConfirmed: isTxConfirmedMissing,
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      ;[...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.dialog-head button')!.click()
    })
    expect(container.textContent).toContain('Deposit may have been sent')

    await act(async () => {
      confirmGateMissing.reject(new Error(`Timed out waiting for transaction ${txHashMissing} to confirm.`))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(isTxConfirmedMissing).toHaveBeenCalledWith(txHashMissing)
    expect(container.textContent).not.toContain('Deposit may have been sent')
    expect(container.textContent).toContain('was not seen on chain, but it may still arrive.')
    const depBtnAfter = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    expect(depBtnAfter.disabled).toBe(false)
    await act(async () => {
      depBtnAfter.click()
    })
    expect(container.querySelector('.dialog')).not.toBeNull()
  })

  it.each([
    [2_999_830_000n, '2,999.830000'],
    [9_999_830_000n, '9,999.830000'],
  ])('labels a restored pending ADA withdrawal of %s as net', async (lovelace, display) => {
    const txHash = '77'.repeat(32)
    const confirmGate = deferred<void>()
    const awaitConfirmation = vi.fn(() => confirmGate.promise)
    mockApi.impl.current = makeFakeApi({
      getPendingTx: vi.fn(async () => ({ kind: 'reclaim' as const, txHash, lovelace })),
      awaitConfirmation,
    })
    await act(async () => root.render(<AppShell />))
    expect(awaitConfirmation).toHaveBeenCalledWith(txHash)
    const banner = container.querySelector('.notice')
    expect(banner?.textContent).toContain('ADA withdrawal submitted')
    expect(banner?.textContent).toContain(`Net to your wallet: ${display} ADA. Waiting for confirmation.`)
    await act(async () => confirmGate.resolve())
  })

  it('retries the active wallet after remount and resumes a pending transaction exactly once', async () => {
    const txHash = 'ab'.repeat(32)
    const gate = deferred<void>()
    const api = makeFakeApi({ awaitConfirmation: vi.fn(() => gate.promise) })
    mockApi.impl.current = api
    await act(async () => root.render(<AppShell />))
    await act(async () => root.render(null))
    const sessions = vi.mocked(api.getSession).mockClear()
      .mockRejectedValueOnce(new Error('TimeoutError')).mockRejectedValueOnce(new Error('TimeoutError'))
    vi.mocked(api.getPendingTx).mockResolvedValue({ kind: 'deposit', txHash, uncertain: true })
    await act(async () => root.render(<AppShell />))
    for (let i = 0; i < 2; i++) {
      const error = container.querySelector('.page [role="alert"]')
      expect(error?.textContent).toContain('Could not check your wallet balance.')
      expect(container.querySelector('.walletbtn-skeleton, .connectpanel')).toBeNull()
      expect(container.textContent).not.toContain('Connect wallet')
      expect(api.awaitConfirmation).not.toHaveBeenCalled()
      const retry = error!.querySelector('button')!
      expect(retry.textContent).toBe('Try again')
      await act(async () => retry.click())
    }
    expect(sessions.mock.calls.slice(1)).toEqual([[{ restore: false }], [{ restore: false }]])
    expect(container.textContent).toContain('Deposit may have been sent')
    const deposit = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!
    expect(deposit().disabled).toBe(true)
    await act(async () => gate.resolve())
    expect(api.awaitConfirmation).toHaveBeenCalledExactlyOnceWith(txHash)
    expect(container.textContent).toContain('Deposit confirmed')
    expect(deposit().disabled).toBe(false)
    expect(api.connect).not.toHaveBeenCalled()
    expect(api.buildTx).not.toHaveBeenCalled()
    expect(api.deposit).not.toHaveBeenCalled()
  })

  it('resumes tracking a stored uncertain pending tx on reload with "may have been sent" banner and disabled buttons (kills A3, A6)', async () => {
    const txHash = '77'.repeat(32)
    const confirmGate = deferred<void>()
    const awaitConfirmation = vi.fn(() => confirmGate.promise)
    mockApi.impl.current = makeFakeApi({
      getPendingTx: vi.fn(async () => ({
        kind: 'deposit' as const,
        txHash,
        lovelace: 10_000_000n,
        uncertain: true,
      })),
      awaitConfirmation,
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(awaitConfirmation).toHaveBeenCalledWith(txHash)
    expect(container.textContent).toContain('Deposit may have been sent')
    expect(container.textContent).not.toContain('Deposit submitted')
    expect(container.querySelector(`a[href*="${txHash}"]`)).not.toBeNull()
    expect([...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.disabled).toBe(
      true,
    )

    await act(async () => {
      confirmGate.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(container.textContent).not.toContain('Deposit may have been sent')
    expect(container.textContent).toContain('Deposit confirmed')
    expect([...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.disabled).toBe(
      false,
    )
  })

  it('ends at Confirmed on a second Confirm after an Unknown when the original tx landed in between (Item 1 in dialog)', async () => {
    const txHash = '88'.repeat(32)
    const confirmGate1 = deferred<void>()
    let confirmCalls = 0
    let depositCalls = 0
    mockApi.impl.current = makeFakeApi({
      deposit: vi.fn(async () => {
        depositCalls++
        if (depositCalls === 1) {
          throw createSubmitUncertainError(txHash, `The transaction may have been sent (hash ${txHash}).`)
        }
        // On 2nd Confirm, live.ts looked up txHash after inputs-spent and returned Submitted.
        return { txHash }
      }),
      awaitConfirmation: vi.fn(() => {
        confirmCalls++
        return confirmCalls === 1 ? confirmGate1.promise : Promise.resolve()
      }),
      isTxConfirmed: vi.fn(async () => false),
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      ;[...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    // First wait runs out without seeing txHash; rebuild runs and re-enables Confirm.
    await act(async () => {
      confirmGate1.reject(new Error('timed out'))
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    expect(primaryBtn(container).disabled).toBe(false)

    // User clicks Confirm again -> returns { txHash } -> dialog reaches Confirmed, never "nothing was sent".
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(container.textContent).toContain('Deposit confirmed')
    expect(container.textContent).not.toMatch(/nothing was sent/i)
  })

  it('shows FUNDS_CHANGED_MESSAGE without appending "Your ADA is not affected" or "Nothing was sent", while keeping it for other rejections', async () => {
    const deposit = vi
      .fn()
      .mockRejectedValueOnce(new Error(FUNDS_CHANGED_MESSAGE))
      .mockRejectedValueOnce(new Error('Transaction rejected: FeeTooSmallUTxO'))
    mockApi.impl.current = makeFakeApi({ deposit })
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
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })

    // First submit: FUNDS_CHANGED_MESSAGE must NOT append "Your ADA is not affected." or "Nothing was sent".
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Transaction not accepted')
    expect(container.textContent).toContain(FUNDS_CHANGED_MESSAGE)
    expect(container.textContent).not.toContain('Your ADA is not affected')
    expect(container.textContent).not.toMatch(/nothing was sent/i)

    // Wait for rebuild after error, then submit again for a normal ledger rejection.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('The transaction could not be sent')
    expect(container.textContent).toContain('Transaction rejected: FeeTooSmallUTxO')
    expect(container.textContent).toContain('Your ADA is not affected.')
  })

  it('still clears the pending banner and re-enables buttons when closed-dialog isTxConfirmed rejects (kills S7)', async () => {
    const txHash = '66'.repeat(32)
    const confirmGate = deferred<void>()
    const isTxConfirmed = vi.fn(async () => {
      throw new Error('lookup failed')
    })
    mockApi.impl.current = makeFakeApi({
      deposit: vi.fn(async () => ({ txHash })),
      awaitConfirmation: vi.fn(() => confirmGate.promise),
      isTxConfirmed,
    })

    await act(async () => {
      root.render(<AppShell />)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      ;[...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.click()
    })
    await act(async () => {
      setInputValue(container.querySelector<HTMLInputElement>('input#amount')!, '10')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350)
    })
    await act(async () => {
      primaryBtn(container).click()
      await Promise.resolve()
    })
    // Close the dialog while waiting so the closed-dialog lookup runs on timeout.
    await act(async () => {
      ;[...container.querySelectorAll('button')]
        .find((b) => b.textContent?.trim() === 'Close')!
        .click()
    })
    expect(container.textContent).toContain('Deposit submitted')
    expect(
      [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.disabled,
    ).toBe(true)

    // Confirmation wait times out and isTxConfirmed rejects -> .catch(() => false) keeps cleanup running.
    await act(async () => {
      confirmGate.reject(new Error(`Timed out waiting for transaction ${txHash} to confirm.`))
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(isTxConfirmed).toHaveBeenCalledWith(txHash)
    expect(container.textContent).not.toContain('Deposit submitted')
    expect(
      [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Deposit')!.disabled,
    ).toBe(false)
    expect(container.textContent).toContain(`Timed out waiting for transaction ${txHash} to confirm.`)
  })
})

describe('ProviderDialog Demeter choice, validation, save, and masking (happy-dom)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.localStorage.removeItem(PROVIDER_STORAGE_KEY)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    window.localStorage.removeItem(PROVIDER_STORAGE_KEY)
    vi.restoreAllMocks()
  })

  it('lists Demeter first with a short privacy line, rejects invalid keys, saves valid trimmed key, and masks it when reopened', async () => {
    const onSaved = vi.fn()
    await act(async () => {
      root.render(<ProviderDialog network="preprod" onClose={() => {}} onSaved={onSaved} />)
    })

    // Demeter is first and selected by default; Blockfrost and Koios stay available.
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(['Demeter', 'Blockfrost', 'Koios'])
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    expect(container.textContent).toContain('Keys stay in this browser and go only to your provider.')

    const saveBtn = () =>
      [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Save provider',
      )!

    // Empty key refused.
    await act(async () => {
      saveBtn().click()
    })
    expect(container.textContent).toContain('Enter a Demeter API key.')
    expect(onSaved).not.toHaveBeenCalled()
    expect(loadStoredProvider(window.localStorage)).toBeNull()

    // Invalid hostname keys refused (URL, dot, space, leading/trailing hyphen, >63 chars).
    const input = container.querySelector<HTMLInputElement>('input#demeter-api-key')!
    expect(input.type).toBe('password')
    for (const bad of [
      'https://dmtr_key.cardano-preprod.blockfrost-m1.demeter.run',
      'bad.key',
      'bad key',
      '-leading',
      'trailing-',
      'a'.repeat(64),
    ]) {
      await act(async () => {
        setInputValue(input, bad)
      })
      await act(async () => {
        saveBtn().click()
      })
      expect(container.textContent).toContain('Paste the API key from your Demeter port.')
      expect(onSaved).not.toHaveBeenCalled()
      expect(loadStoredProvider(window.localStorage)).toBeNull()
    }

    // Valid key with whitespace trims and saves to localStorage.
    const validKey = 'dmtr_blockfrost1_preprod_saved_key_42'
    await act(async () => {
      setInputValue(input, `  ${validKey}  `)
    })
    await act(async () => {
      saveBtn().click()
    })
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(loadStoredProvider(window.localStorage)).toEqual({ kind: 'demeter', apiKey: validKey })

    // Reopen dialog after saving: masked input, saved indicator, zero key text anywhere in DOM,
    // and saving again without re-typing preserves the saved key.
    await act(async () => {
      root.unmount()
    })
    root = createRoot(container)
    await act(async () => {
      root.render(<ProviderDialog network="preprod" onClose={() => {}} onSaved={onSaved} />)
    })

    const reopenedInput = container.querySelector<HTMLInputElement>('input#demeter-api-key')!
    expect(reopenedInput.type).toBe('password')
    expect(reopenedInput.value).toBe('')
    expect(reopenedInput.placeholder).toContain('••••')
    expect(container.textContent).toContain('Saved')
    expect(container.textContent).not.toContain(validKey)
    expect(container.innerHTML).not.toContain(validKey)

    await act(async () => {
      saveBtn().click()
    })
    expect(onSaved).toHaveBeenCalledTimes(2)
    expect(loadStoredProvider(window.localStorage)).toEqual({ kind: 'demeter', apiKey: validKey })
  })
})

describe('ConnectDialog devnet wallet guard (happy-dom)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('names test ADA funding and puts the devnet command behind Details without hiding retry', async () => {
    vi.useFakeTimers()
    try {
      const gate = deferred<WalletSession>()
      const connect = vi.fn(() => gate.promise)
      mockApi.impl.current = makeFakeApi({ detectWallets: async () => [{ id: 'vigil-devnet', name: 'Devnet wallet' }], connect })
      await act(async () => root.render(<ConnectDialog isDevnet onClose={() => {}} onConnected={() => {}} />))
      await act(async () => container.querySelector<HTMLButtonElement>('button.wallet-row')!.click())
      expect(container.querySelector('.wallet-sub')?.textContent).toBe('Adding test ADA')
      await act(async () => vi.advanceTimersByTimeAsync(8000))
      expect(container.querySelector('.wallet-sub')?.textContent).toBe('Still adding test ADA')
      await act(async () => gate.reject(new Error(DEVNET_UNREACHABLE_MESSAGE)))
      const notice = container.querySelector('.notice')!
      expect(notice.textContent).toContain('The devnet is not answering.')
      expect(notice.textContent).not.toContain('just dev')
      expect(notice.querySelector('button')?.textContent).toBe('Try again')
      const details = container.querySelector<HTMLDetailsElement>('details.tx-details')
      expect(details?.open).toBe(false)
      expect(details?.textContent).toContain('Start it with `just dev`, then try again.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('never renders the built-in devnet wallet off devnet, and shows it on devnet', async () => {
    mockApi.impl.current = makeFakeApi({
      detectWallets: vi.fn(async () => [
        { id: 'vigil-devnet', name: 'Devnet wallet (test keys, this machine only)' },
        { id: 'lace', name: 'Lace' },
      ]),
    })

    await act(async () => {
      root.render(<ConnectDialog network="preprod" isDevnet={false} onClose={() => {}} onConnected={() => {}} />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Lace')
    expect(container.textContent).not.toContain('Devnet wallet')

    await act(async () => {
      root.render(<ConnectDialog network="preprod" isDevnet onClose={() => {}} onConnected={() => {}} />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    // The row shows the short name; the full label stays the accessible name the e2e locator matches.
    const row = container.querySelector('button.wallet-row')!
    expect(row.getAttribute('aria-label')).toBe('Devnet wallet (test keys, this machine only)')
    expect(row.querySelector('.wallet-name')!.textContent).toBe('Devnet wallet')
    expect(row.textContent).toContain('Built-in')
    expect(container.querySelector('.dialog-note')).toBeNull()
  })
})

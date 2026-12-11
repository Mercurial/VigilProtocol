// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_MIN_STAKE_LOVELACE } from 'vigil-off-chain'
import type { Account, Pool, PoolGroup, SetupStatus, WalletSession } from './api/types'
import { AppScreen } from './AppShell'
import { How } from './how'
import { Landing } from './landing'
import { AccountPage, ActivityPage, MissingProvider, NoAccount, NotDeployed, OverviewPage, PoolsPage, PoolsTable, startPool, type Actions } from './screens'
import {
  canOpenTxDialog,
  dialogReqKey,
  finalizeConfirmedTx,
  initTxDialogState,
  isDialogConfirmReady,
  txDialogReducer,
} from './txDialogState'
import { AddressAnatomy } from './ui'

const POOL_GRADA: Pool = {
  id: 'pool1grada0000000000000000000000000000000000000000000000',
  ticker: 'GRADA',
  name: 'GRADA Preprod Pool',
  health: 'healthy',
  saturation: 0.42,
  margin: 0.02,
  fixedCost: 170_000_000n,
  pledge: 500_000_000_000n,
  annualisedReturn: 0.0563,
  history: [
    { epoch: 270, blocks: 5, activeStake: 0n, returnRate: 0.0563 / 73 },
    { epoch: 271, blocks: 6, activeStake: 0n, returnRate: 0.0563 / 73 },
    { epoch: 272, blocks: 4, activeStake: 0n, returnRate: 0.0563 / 73 },
    { epoch: 273, blocks: 7, activeStake: 0n, returnRate: 0.0563 / 73 },
    { epoch: 274, blocks: 5, activeStake: 0n, returnRate: 0.0563 / 73 },
  ],
}

const OUTSIDE_POOL: Pool = {
  id: 'pool1outside00000000000000000000000000000000000000000000',
  ticker: 'pool1out…0000',
  name: 'pool1outside00000000000000000000000000000000000000000000',
  health: 'ineligible',
  outsideGroup: true,
  ineligibleReason: 'not in this group',
  saturation: Number.NaN,
  margin: Number.NaN,
  fixedCost: 0n,
  pledge: 0n,
  history: [],
}

const GROUP: PoolGroup = {
  id: 'core',
  name: 'Core',
  rule: 'Curated pools watched by Vigil.',
  pools: [POOL_GRADA],
}

const SESSION_PREPROD: WalletSession = {
  walletId: 'lace',
  walletName: 'Lace',
  network: 'preprod',
  address: 'addr_test1qz0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  lovelace: 50_000_000n,
}

const SESSION_MAINNET: WalletSession = {
  ...SESSION_PREPROD,
  network: 'mainnet',
  address: 'addr1qz0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
}

const SETUP_PREPROD: SetupStatus = {
  network: 'preprod',
  deployed: true,
  hasProvider: true,
  providerLabel: 'Koios',
}

const NOOP_ACTIONS: Actions = {
  tx: () => {},
  open: () => {},
  connect: () => {},
  busy: false,
}

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    status: 'open',
    address: 'addr_test1yr8p30wgx9mzp9dwpv6wu3q2m43fd4x9cxkksza8c9jhvyzwj9wxc3ah2hkd3y202ac3w5rwz5e3yd5dleafsg0smehwgl9r8f',
    group: GROUP,
    pool: POOL_GRADA,
    lovelace: 200_000_000n,
    stakedLovelace: 200_000_000n,
    rewardsLovelace: 0n,
    feeBps: 500,
    minFeeLovelace: 1_140_000n,
    depositLovelace: 2_000_000n,
    operatorPaused: false,
    advice: { action: 'stay', epoch: 275, reason: 'GRADA is healthy (5.63%, best in group 5.63%).' },
    currentEpoch: 275,
    rewardHistory: [],
    ...overrides,
  }
}

describe('UI screens and guards', () => {
  it('renders WrongNetwork instead of account or pools when the wallet network does not match deployment', () => {
    const account = makeAccount()
    const readyLoad = {
      state: 'ready' as const,
      data: {
        delegation: { pool: POOL_GRADA, currentEpoch: 275, checkedAt: new Date().toISOString() },
        groups: [GROUP],
        account,
        activity: [],
      },
    }
    for (const pageId of ['overview', 'pools', 'account'] as const) {
      const html = renderToStaticMarkup(
        <AppScreen
          setup={SETUP_PREPROD}
          pageId={pageId}
          session={SESSION_MAINNET}
          load={readyLoad}
          groupsLoad={{ state: 'ready', groups: [GROUP] }}
          actions={NOOP_ACTIONS}
          onOpenProvider={() => {}}
          onRetryGroups={() => {}}
          onRetryAccount={() => {}}
          onDisconnect={() => {}}
        />,
      )
      expect(html).toContain('Switch your wallet to preprod')
      expect(html).toContain('Lace is on mainnet')
      expect(html).not.toContain('In your account')
      expect(html).not.toContain('Core pools')
    }
  })

  it('shows annualised return in PoolsTable matching Overview and CLI', () => {
    const html = renderToStaticMarkup(<PoolsTable pools={[POOL_GRADA]} currentId={POOL_GRADA.id} />)
    expect(html).toContain('Annualised return')
    expect(html).toContain('5.63%')
    expect(html).not.toContain('0.39%')
  })

  it('renders honest Activity copy without claiming operator-signature verification', () => {
    const html = renderToStaticMarkup(
      <ActivityPage account={makeAccount()} activity={[]} network="preprod" />,
    )
    expect(html).not.toContain("Only the transactions Vigil&#x27;s operator signed")
    expect(html).not.toContain("Only the transactions Vigil's operator signed")
    expect(html).toContain('84445')
  })

  it('shows real pool id and "Not in this group" with no fabricated metrics for an outside-group pool', () => {
    const acc = makeAccount({ pool: OUTSIDE_POOL })
    const overviewHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={acc} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(overviewHtml).toContain(OUTSIDE_POOL.id)
    expect(overviewHtml).toContain('Not in this group')
    expect(overviewHtml).not.toContain('NaN')
    expect(overviewHtml).not.toContain('Devnet pool')

    const accountHtml = renderToStaticMarkup(
      <AccountPage session={SESSION_PREPROD} account={acc} actions={NOOP_ACTIONS} />,
    )
    expect(accountHtml).toContain(OUTSIDE_POOL.id)
    expect(accountHtml).toContain('not in this group')
  })

  it('shows distinct empty-account and below-100-ADA notices and hides both at or above the floor', () => {
    const emptyAcc = makeAccount({ lovelace: 0n, stakedLovelace: 0n })
    const emptyOverview = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={emptyAcc} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(emptyOverview).toContain('No ADA staked yet')
    expect(emptyOverview).toContain('Deposit ADA to start earning. Vigil manages accounts with at least 100 ADA.')
    expect(emptyOverview).not.toContain('It still earns with its current pool.')

    const emptyAccount = renderToStaticMarkup(
      <AccountPage session={SESSION_PREPROD} account={emptyAcc} actions={NOOP_ACTIONS} />,
    )
    expect(emptyAccount).toContain('Deposit ADA to start earning. Vigil manages accounts with at least 100 ADA.')

    const below = makeAccount({
      lovelace: DEFAULT_MIN_STAKE_LOVELACE - 1_000_000n,
      stakedLovelace: DEFAULT_MIN_STAKE_LOVELACE - 1_000_000n,
    })
    const belowHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={below} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(belowHtml).toContain('Below 100 ADA')
    expect(belowHtml).toContain(
      'Vigil does not move this account until it reaches 100 ADA. It still earns with its current pool.',
    )

    const belowAccountHtml = renderToStaticMarkup(
      <AccountPage session={SESSION_PREPROD} account={below} actions={NOOP_ACTIONS} />,
    )
    expect(belowAccountHtml).toContain(
      'Vigil does not move this account until it reaches 100 ADA. It still earns with its current pool.',
    )

    const above = makeAccount({
      lovelace: DEFAULT_MIN_STAKE_LOVELACE,
      stakedLovelace: DEFAULT_MIN_STAKE_LOVELACE,
    })
    const aboveHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={above} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(aboveHtml).not.toContain('No ADA staked yet')
    expect(aboveHtml).not.toContain('Vigil does not move this account')
  })

  it('disables the TxDialog confirm button on decline, submit error, review-expired, or epoch-change until rebuild completes', () => {
    const base = {
      kind: 'withdraw' as const,
      needsAmount: false,
      amount: null,
      accountRev: 'open:200000000:8000000:275',
      rewards: 8_000_000n,
      nothingArrives: false,
    }
    const reqFor = (s: ReturnType<typeof initTxDialogState>, rev = base.accountRev) =>
      dialogReqKey({ kind: base.kind, amount: base.amount, accountRev: rev, buildRev: s.buildRev })
    const readyFor = (s: ReturnType<typeof initTxDialogState>, rev = base.accountRev) =>
      isDialogConfirmReady({ ...base, state: s, reqKey: reqFor(s, rev) })

    // Initial state: disabled before build completes, enabled once build_ok matches reqKey.
    let s = initTxDialogState()
    expect(readyFor(s)).toBe(false)
    const key0 = reqFor(s)
    s = txDialogReducer(s, { type: 'build_started', key: key0 })
    expect(readyFor(s)).toBe(false)
    s = txDialogReducer(s, {
      type: 'build_ok',
      key: key0,
      built: { networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n },
    })
    expect(readyFor(s)).toBe(true)

    // Wallet decline: button MUST be disabled immediately until a fresh rebuild for the new reqKey returns.
    s = txDialogReducer(s, { type: 'submit_start' })
    expect(readyFor(s)).toBe(false)
    s = txDialogReducer(s, { type: 'submit_rejected' })
    expect(s.notice).toBe('rejected')
    expect(s.signing).toBe(false)
    expect(readyFor(s)).toBe(false)

    // A stale build_ok carrying the previous reqKey must NOT re-enable the button.
    s = txDialogReducer(s, {
      type: 'build_ok',
      key: key0,
      built: { networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n },
    })
    expect(readyFor(s)).toBe(false)

    // Once the rebuild for the new reqKey completes, the button re-enables.
    const key1 = reqFor(s)
    expect(key1).not.toBe(key0)
    s = txDialogReducer(s, { type: 'build_started', key: key1 })
    expect(readyFor(s)).toBe(false)
    s = txDialogReducer(s, {
      type: 'build_ok',
      key: key1,
      built: { networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n },
    })
    expect(readyFor(s)).toBe(true)

    // Generic submit error also disables the button until rebuilt.
    s = txDialogReducer(s, { type: 'submit_start' })
    s = txDialogReducer(s, { type: 'submit_error', error: 'Transaction rejected: BadInputsUTxO' })
    expect(s.error).toContain('BadInputsUTxO')
    expect(readyFor(s)).toBe(false)
    const key2 = reqFor(s)
    s = txDialogReducer(s, {
      type: 'build_ok',
      key: key2,
      built: { networkFeeLovelace: 280_000n, vigilFeeLovelace: 1_140_000n, withdrawnLovelace: 8_000_000n },
    })
    expect(readyFor(s)).toBe(true)

    // Review expired with async account refresh: button stays disabled during refresh AND rebuild.
    s = txDialogReducer(s, { type: 'submit_start' })
    s = txDialogReducer(s, { type: 'submit_expired', willRefresh: true })
    expect(s.notice).toBe('expired')
    expect(s.refreshing).toBe(true)
    expect(readyFor(s)).toBe(false)
    s = txDialogReducer(s, { type: 'refresh_done' })
    expect(s.refreshing).toBe(false)
    expect(readyFor(s)).toBe(false)
    const key3 = reqFor(s)
    s = txDialogReducer(s, {
      type: 'build_ok',
      key: key3,
      built: { networkFeeLovelace: 280_000n, vigilFeeLovelace: 2_500_000n, withdrawnLovelace: 50_000_000n },
    })
    expect(readyFor(s)).toBe(true)

    // Epoch/rewards balance changed with async refresh: button stays disabled until refresh + rebuild complete.
    s = txDialogReducer(s, { type: 'submit_start' })
    s = txDialogReducer(s, { type: 'submit_epoch_changed', willRefresh: true })
    expect(s.notice).toBe('epochChanged')
    expect(readyFor(s)).toBe(false)
    s = txDialogReducer(s, { type: 'refresh_done' })
    expect(readyFor(s)).toBe(false)
    const key4 = reqFor(s)
    s = txDialogReducer(s, {
      type: 'build_ok',
      key: key4,
      built: { networkFeeLovelace: 280_000n, vigilFeeLovelace: 2_500_000n, withdrawnLovelace: 50_000_000n },
    })
    expect(readyFor(s)).toBe(true)
  })

  it('refreshes account state before marking a transaction confirmed and blocks non-open dialogs without an account', async () => {
    const order: string[] = []
    await finalizeConfirmedTx({
      confirm: async () => { order.push('confirm') },
      refreshAfterConfirm: async () => {
        await new Promise((r) => setTimeout(r, 5))
        order.push('refresh')
      },
      markDone: () => { order.push('confirmed') },
    })
    expect(order).toEqual(['confirm', 'refresh', 'confirmed'])

    // A lagging provider failure during refresh must still mark the tx confirmed (never stuck in pending).
    const orderOnErr: string[] = []
    await finalizeConfirmedTx({
      confirm: async () => { orderOnErr.push('confirm') },
      refreshAfterConfirm: async () => {
        orderOnErr.push('refresh-fail')
        throw new Error('provider lagging')
      },
      markDone: () => { orderOnErr.push('confirmed') },
    })
    expect(orderOnErr).toEqual(['confirm', 'refresh-fail', 'confirmed'])

    // Opening a deposit/reclaim/withdraw/close dialog requires a loaded account; open does not.
    expect(canOpenTxDialog('open', SESSION_PREPROD, { account: null })).toBe(true)
    expect(canOpenTxDialog('deposit', SESSION_PREPROD, { account: null })).toBe(false)
    expect(canOpenTxDialog('reclaim', SESSION_PREPROD, { account: null })).toBe(false)
    expect(canOpenTxDialog('withdraw', SESSION_PREPROD, { account: null })).toBe(false)
    expect(canOpenTxDialog('close', SESSION_PREPROD, { account: null })).toBe(false)
    expect(canOpenTxDialog('deposit', SESSION_PREPROD, { account: makeAccount() })).toBe(true)
    expect(canOpenTxDialog('open', null, { account: null })).toBe(false)
  })

  it('uses network-aware explorer links in AddressAnatomy', () => {
    const mainnetHtml = renderToStaticMarkup(
      <AddressAnatomy address={SESSION_MAINNET.address} network="mainnet" />,
    )
    expect(mainnetHtml).toContain(`https://cardanoscan.io/address/${SESSION_MAINNET.address}`)
    expect(mainnetHtml).not.toContain('preprod.cardanoscan.io')
  })

  it('omits Demo links everywhere and points unconfigured setup screens at just dev', () => {
    const landingHtml = renderToStaticMarkup(<Landing />)
    expect(landingHtml).toContain('class="particles"')
    expect(landingHtml).toContain('01 / 04')
    expect(landingHtml).toContain('04 / 04')
    expect(landingHtml).not.toMatch(/demo/i)

    const howHtml = renderToStaticMarkup(<How />)
    expect(howHtml).toContain('class="particles"')
    expect(howHtml).not.toMatch(/demo/i)

    const missingHtml = renderToStaticMarkup(<MissingProvider network="preprod" onConfigure={() => {}} />)
    expect(missingHtml).toContain('just dev')
    expect(missingHtml).toContain('Configure provider')
    expect(missingHtml).not.toMatch(/demo/i)

    const notDeployedHtml = renderToStaticMarkup(<NotDeployed network="preprod" />)
    expect(notDeployedHtml).toContain('just dev')
    expect(notDeployedHtml).not.toMatch(/demo/i)
  })

  it('shows devnet simulation controls and notices only when isDevnet is true', () => {
    const producingPool: Pool = { ...POOL_GRADA, ticker: 'NORTH', producing: true, simState: 'healthy' }
    const group: PoolGroup = { ...GROUP, pools: [producingPool] }
    const acc = makeAccount({ group, pool: producingPool })

    const preprodOverview = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={acc} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(preprodOverview).not.toContain('Make something happen to your pool')
    expect(preprodOverview).not.toContain('Stop producing blocks')

    const devnetOverview = renderToStaticMarkup(
      <OverviewPage
        session={SESSION_PREPROD}
        account={acc}
        activity={[]}
        actions={NOOP_ACTIONS}
        isDevnet
        onSetPoolState={() => {}}
      />,
    )
    expect(devnetOverview).toContain('Make something happen to your pool')
    expect(devnetOverview).toContain('Stop producing blocks')
    expect(devnetOverview).toContain('Announce retirement')
    expect(devnetOverview).toContain('Push over 90% saturation')

    const preprodPools = renderToStaticMarkup(<PoolsPage groups={[group]} currentId={producingPool.id} />)
    expect(preprodPools).not.toContain('Devnet: pool numbers are simulated')
    expect(preprodPools).not.toContain('Pays rewards on this devnet')
    expect(preprodPools).not.toContain('Simulate')

    const devnetPools = renderToStaticMarkup(
      <PoolsPage groups={[group]} currentId={producingPool.id} isDevnet onSetPoolState={() => {}} />,
    )
    expect(devnetPools).toContain('Devnet: pool numbers are simulated')
    expect(devnetPools).toContain('Pays rewards on this devnet')
    expect(devnetPools).toContain('Simulate')
  })

  it('blocks opening in stopped and empty groups, but lets another group open and the stopped group recover', async () => {
    const north: Pool = { ...POOL_GRADA, id: 'north', ticker: 'NORTH', health: 'ineligible', producing: true, simState: 'stopped' }
    const tide: Pool = { ...north, id: 'tide', ticker: 'TIDE' }
    const solo: PoolGroup = { ...GROUP, id: 'solo', name: 'Solo', pools: [north, tide] }
    const green: PoolGroup = { ...GROUP, id: 'green', name: 'Green' }
    const empty: PoolGroup = { ...GROUP, id: 'empty', name: 'Empty', pools: [] }
    const recoveredSolo: PoolGroup = { ...solo, pools: [{ ...north, health: 'healthy', simState: 'healthy' }, tide] }
    const actions = { ...NOOP_ACTIONS, open: vi.fn() }
    const delegation = { pool: null, currentEpoch: 275, checkedAt: new Date().toISOString() }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const render = (groups: PoolGroup[]) => act(async () => {
      root.render(<NoAccount session={SESSION_PREPROD} delegation={delegation} groups={groups} actions={actions} />)
    })
    const select = (index: number) => act(async () => {
      container.querySelectorAll<HTMLInputElement>('input[name="group"]')[index]!.click()
    })
    const open = () => container.querySelector<HTMLButtonElement>('.openbar button')!
    try {
      await render([solo, green, empty])
      expect(container.querySelector('.startnote')!.textContent).toContain('No eligible pool in Solo')
      expect(open().disabled).toBe(true)
      await act(async () => { open().click() })
      expect(actions.open).not.toHaveBeenCalled()

      await select(1)
      expect(open().disabled).toBe(false)
      await act(async () => { open().click() })
      expect(actions.open).toHaveBeenLastCalledWith(green)

      await select(2)
      expect(container.querySelector('.startnote')!.textContent).toContain('No eligible pool in Empty')
      expect(open().disabled).toBe(true)
      await select(0)
      expect(open().disabled).toBe(true)

      await render([recoveredSolo, green, empty])
      expect(container.querySelector('.startnote')!.textContent).toContain('Your account would start in NORTH')
      expect(open().disabled).toBe(false)
      await act(async () => { open().click() })
      expect(actions.open).toHaveBeenLastCalledWith(recoveredSolo)
      expect(actions.open).toHaveBeenCalledTimes(2)

      await render([])
      expect(container.querySelector('.startnote')!.textContent).toContain('No pool groups are available')
      expect(open().disabled).toBe(true)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      vi.unstubAllGlobals()
    }
  })

  it('picks the best eligible pool in startPool and hides devnet incident controls for non-producing pools', () => {
    const nonProducingKelp: Pool = {
      id: 'pool1kelp00000000000000000000000000000000000000000000000',
      ticker: 'KELP',
      name: 'Kelp Staking',
      health: 'ineligible',
      ineligibleReason: '2 of last 2 epochs without blocks',
      producing: false,
      saturation: 0,
      margin: 0.02,
      fixedCost: 170_000_000n,
      pledge: 100_000_000_000n,
      annualisedReturn: Number.NaN,
      history: [
        { epoch: 8, blocks: 0, activeStake: 0n, returnRate: 0 },
        { epoch: 9, blocks: 0, activeStake: 0n, returnRate: 0 },
      ],
    }
    const north: Pool = {
      ...POOL_GRADA,
      id: 'pool1north0000000000000000000000000000000000000000000000',
      ticker: 'NORTH',
      name: 'North Star Pool',
      producing: true,
      simState: 'healthy',
      annualisedReturn: 0.0342,
    }
    const tide: Pool = {
      ...POOL_GRADA,
      id: 'pool1tide00000000000000000000000000000000000000000000000',
      ticker: 'TIDE',
      name: 'Tide Pool',
      producing: true,
      simState: 'healthy',
      annualisedReturn: 0.033,
    }
    const reef: Pool = {
      ...POOL_GRADA,
      id: 'pool1reef00000000000000000000000000000000000000000000000',
      ticker: 'REEF',
      name: 'Reef Pool',
      producing: true,
      simState: 'healthy',
      annualisedReturn: 0.0315,
    }

    // Even when KELP appears first and pools are unsorted, startPool chooses NORTH (core/solo) and REEF (green).
    const coreGroup: PoolGroup = { ...GROUP, id: 'core', pools: [nonProducingKelp, tide, north] }
    const greenGroup: PoolGroup = { ...GROUP, id: 'green', name: 'Green', pools: [nonProducingKelp, reef] }
    expect(startPool(coreGroup, null)?.ticker).toBe('NORTH')
    expect(startPool(coreGroup, nonProducingKelp)?.ticker).toBe('NORTH')
    expect(startPool(coreGroup, tide)?.ticker).toBe('TIDE')
    const stoppedTide: Pool = { ...tide, health: 'ineligible', simState: 'stopped' }
    expect(startPool({ ...coreGroup, pools: [stoppedTide, north] }, tide)).toBe(north)
    expect(startPool({ ...coreGroup, pools: [stoppedTide] }, tide)).toBeUndefined()
    expect(startPool(greenGroup, null)?.ticker).toBe('REEF')

    // PoolsTable offers incident controls only for producing pools and renders a dash (not 0.00%) for KELP.
    const tableHtml = renderToStaticMarkup(
      <PoolsTable pools={[north, nonProducingKelp]} currentId={north.id} isDevnet onSetPoolState={() => {}} />,
    )
    expect(tableHtml).toContain('Simulate state for NORTH')
    expect(tableHtml).not.toContain('Simulate state for KELP')
    expect(tableHtml).toContain('2 of last 2 epochs without blocks')
    expect(tableHtml).toContain('<span>—</span>')
    expect(tableHtml).not.toContain('0.00%')

    // OverviewPage hides the incident card when an account sits on a non-producing pool.
    const kelpAcc = makeAccount({ group: coreGroup, pool: nonProducingKelp })
    const kelpOverview = renderToStaticMarkup(
      <OverviewPage
        session={SESSION_PREPROD}
        account={kelpAcc}
        activity={[]}
        actions={NOOP_ACTIONS}
        isDevnet
        onSetPoolState={() => {}}
      />,
    )
    expect(kelpOverview).not.toContain('Make something happen to your pool')
    expect(kelpOverview).not.toContain('Stop producing blocks')

    // "Next in line" on Overview and PoolsTable never picks a non-producing (ineligible) pool.
    const onlyNorthHealthyGroup: PoolGroup = { ...GROUP, id: 'core', pools: [north, nonProducingKelp] }
    const northAcc = makeAccount({ group: onlyNorthHealthyGroup, pool: north })
    const overviewNoNext = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={northAcc} activity={[]} actions={NOOP_ACTIONS} isDevnet />,
    )
    expect(overviewNoNext).toContain('No other healthy pool')
    expect(overviewNoNext).not.toContain('Next in line <b>KELP</b>')
    expect(tableHtml).not.toContain('Next in line')
  })
})

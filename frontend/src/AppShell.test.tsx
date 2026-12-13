// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MIN_STAKE_LOVELACE } from 'vigil-off-chain'
import type { Account, Pool, PoolGroup, SetupStatus, WalletSession } from './api/types'
import AppShell, { AppScreen } from './AppShell'
import { api } from './api'
import { demeterAuthErrorMessage, loadStoredProvider, RATE_LIMIT_MESSAGE, saveStoredProvider } from './api/provider'
import { How } from './how'
import { Landing } from './landing'
import { AccountPage, ActivityPage, ConnectPanel, LoadError, MissingProvider, NoAccount, NotDeployed, OverviewPage, PoolsPage, PoolsTable, RewardsPage, startPool, type Actions } from './screens'
import {
  canOpenTxDialog,
  CONFIRM_REFRESH_TIMEOUT_MS,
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
  it.each([[false, 'Preprod'], [true, 'Devnet']] as const)('renders WrongNetwork for devnet = %s', (isDevnet, target) => {
    const account = makeAccount()
    const readyLoad = {
      state: 'ready' as const,
      data: {
        groups: [GROUP],
        account,
        activity: [],
      },
    }
    for (const pageId of ['overview', 'pools', 'account'] as const) {
      const html = renderToStaticMarkup(
        <AppScreen
          setup={{ ...SETUP_PREPROD, isDevnet }}
          pageId={pageId}
          session={SESSION_MAINNET}
          load={readyLoad}
          groupsLoad={{ state: 'ready', groups: [GROUP] }}
          actions={NOOP_ACTIONS}
          providerOpen={false}
          onOpenProvider={() => {}}
          onProviderSaved={() => {}}
          onRetryGroups={() => {}}
          onRetryAccount={() => {}}
          onDisconnect={() => {}}
        />,
      )
      expect(html).toContain(`Switch your wallet to ${target}`)
      expect(html).toContain('Lace is on Mainnet')
      expect(html).not.toContain('In your account')
      expect(html).not.toContain('Core pools')
    }
  })

  it.each([demeterAuthErrorMessage('preprod'), RATE_LIMIT_MESSAGE, 'provider raw dmtr_fixture_secret'])('only shows allowlisted recovery guidance: %s', (message) => {
    const views = [
      renderToStaticMarkup(<LoadError message={message} onRetry={() => {}} />),
      renderToStaticMarkup(<ConnectPanel page="overview" groups={null} groupsError={message} onRetryGroups={() => {}} actions={NOOP_ACTIONS} />),
    ]
    for (const view of views) {
      expect(view).toContain('Try again')
      expect(view).toContain('Your ADA is not affected.')
      if (message === RATE_LIMIT_MESSAGE) expect(view).toContain(RATE_LIMIT_MESSAGE)
      else if (message.startsWith('Demeter did not accept')) expect(view).toContain(`${message} Check the key in provider settings.`)
      else expect(view).not.toContain('dmtr_fixture_secret')
    }
  })

  it('shows annualised return in PoolsTable matching Overview and CLI', () => {
    const html = renderToStaticMarkup(<PoolsTable pools={[POOL_GRADA]} currentId={POOL_GRADA.id} />)
    const el = document.createElement('div')
    el.innerHTML = html
    const blocks = el.querySelector('th[title="Blocks in the latest reported epoch"]')
    const yearly = el.querySelector('th[title="Yearly return to delegators, mean of the last 5 epochs"]')
    expect(blocks?.querySelector('.th-sub')?.textContent).toBe('latest report')
    expect(yearly?.querySelector('.th-sub')?.textContent).toBe('est. yearly')
    expect(el.querySelector('td.col-blocks')?.getAttribute('data-label')).toBe('Blocks · reported epoch 274')
    expect(el.querySelector('td.col-return')?.getAttribute('data-label')).toBe('Est. yearly return')
    expect(html).toContain('5.63%')
    expect(html).not.toContain('0.39%')
  })

  it('does not invent a block count or epoch when history is missing', () => {
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(<PoolsTable pools={[OUTSIDE_POOL]} />)
    const blocks = el.querySelector('td.col-blocks')
    expect(blocks?.getAttribute('data-label')).toBe('Blocks')
    expect(blocks?.textContent).toBe('—')
  })

  it('shows empty groups instead of loading on signed-out overview and Pools', () => {
    const views = [renderToStaticMarkup(<ConnectPanel page="overview" groups={[]} actions={NOOP_ACTIONS} />),
      renderToStaticMarkup(<PoolsPage groups={[]} />)]
    for (const view of views) {
      expect(view).toContain('No pool groups are available.')
      expect(view).not.toContain('Loading pools')
      expect(view).not.toContain('tableskel')
    }
  })

  it('renders honest Activity copy without claiming operator-signature verification', () => {
    const html = renderToStaticMarkup(
      <ActivityPage account={makeAccount()} activity={[]} network="preprod" />,
    )
    expect(html).not.toContain("Only the transactions Vigil&#x27;s operator signed")
    expect(html).not.toContain("Only the transactions Vigil's operator signed")
    expect(html).toContain('Published moves for this account: the pool left, the pool chosen and the reason.')
    expect(html).toContain('Account address on the explorer')
    expect(html).toContain('No published moves yet.')
    expect(html).toContain('For 3 to 4 epochs, rewards may still come from the previous pool.')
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
    expect(emptyOverview).toContain('Nothing staked yet')
    expect(emptyOverview).toContain('Deposit 100 ADA or more and Vigil manages it.')
    expect(emptyOverview).not.toContain('It still earns. Vigil moves stake from 100 ADA.')

    const emptyAccount = renderToStaticMarkup(
      <AccountPage session={SESSION_PREPROD} account={emptyAcc} actions={NOOP_ACTIONS} />,
    )
    expect(emptyAccount).toContain('Deposit 100 ADA or more and Vigil manages it.')

    const below = makeAccount({
      lovelace: DEFAULT_MIN_STAKE_LOVELACE - 1_000_000n,
      stakedLovelace: DEFAULT_MIN_STAKE_LOVELACE - 1_000_000n,
    })
    const belowHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={below} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(belowHtml).toContain('Below 100 ADA')
    expect(belowHtml).toContain(
      'It still earns. Vigil moves stake from 100 ADA.',
    )

    const belowAccountHtml = renderToStaticMarkup(
      <AccountPage session={SESSION_PREPROD} account={below} actions={NOOP_ACTIONS} />,
    )
    expect(belowAccountHtml).toContain(
      'It still earns. Vigil moves stake from 100 ADA.',
    )

    const above = makeAccount({
      lovelace: DEFAULT_MIN_STAKE_LOVELACE,
      stakedLovelace: DEFAULT_MIN_STAKE_LOVELACE,
    })
    const aboveHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={above} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(aboveHtml).not.toContain('Nothing staked yet')
    expect(aboveHtml).not.toContain('Below 100 ADA')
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

  it('omits Demo links everywhere and keeps setup screens actionable', () => {
    const landingHtml = renderToStaticMarkup(<Landing />)
    expect(landingHtml).toContain('class="particles"')
    expect(landingHtml).toContain('01 / 04')
    expect(landingHtml).toContain('04 / 04')
    expect(landingHtml).not.toMatch(/demo/i)

    const howHtml = renderToStaticMarkup(<How />)
    expect(howHtml).toContain('class="particles"')
    expect(howHtml).not.toMatch(/demo/i)

    const missingHtml = renderToStaticMarkup(
      <MissingProvider network="preview" providerOpen={false} onConfigure={() => {}} onSaved={() => {}} />,
    )
    expect(missingHtml).toContain('Vigil reads preview through Demeter, Blockfrost or Koios.')
    expect(missingHtml).toContain('Choose provider')
    expect(missingHtml).not.toMatch(/demo/i)

    const notDeployedHtml = renderToStaticMarkup(<NotDeployed network="preprod" />)
    expect(notDeployedHtml).toContain('See the README to run it locally.')
    expect(notDeployedHtml).not.toMatch(/demo/i)
  })

  it('labels simulated metrics at their figures on devnet only', () => {
    const producingPool: Pool = { ...POOL_GRADA, ticker: 'NORTH', producing: true, simState: 'healthy' }
    const idlePool: Pool = { ...POOL_GRADA, id: 'pool-idle', ticker: 'KELP', producing: false }
    const group: PoolGroup = { ...GROUP, pools: [producingPool, idlePool] }
    const acc = makeAccount({ group, pool: producingPool })

    const devnetOverview = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={acc} activity={[]} actions={NOOP_ACTIONS} isDevnet />,
    )
    expect(devnetOverview).not.toContain('Make something happen to your pool')
    expect(devnetOverview).not.toContain('Stop producing blocks')
    expect(devnetOverview).toContain('Rewards per epoch')
    expect(devnetOverview).toContain('Account address')
    const overview = document.createElement('div')
    overview.innerHTML = devnetOverview
    expect(overview.querySelectorAll('.simtag')).toHaveLength(3)
    expect(overview.querySelector('.stat-foot .satcell .simtag')?.textContent).toBe('Simulated')
    expect(overview.querySelector('.facts dt .simtag')?.parentElement?.textContent).toBe('Saturation Simulated')
    expect(overview.querySelector('.why h3 .simtag')?.textContent).toBe('Simulated')
    const liveOverview = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={acc} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(liveOverview).not.toContain('simtag')

    const preprodPools = renderToStaticMarkup(<PoolsPage groups={[group]} currentId={producingPool.id} />)
    expect(preprodPools).not.toContain('simtag')
    const lead = (markup: string) => {
      const page = document.createElement('div')
      page.innerHTML = markup
      return page.querySelector('.pagehead-text')?.textContent
    }
    const copy = 'Vigil moves your stake when your pool becomes ineligible. For a better return it needs over 5% more'
    expect(lead(preprodPools)).toBe(`${copy} and waits 3 epochs between moves.`)
    expect(lead(renderToStaticMarkup(<PoolsPage groups={null} cooldownEpochs={0} />))).toBe(`${copy}.`)

    const devnetPools = renderToStaticMarkup(<PoolsPage groups={[group]} currentId={producingPool.id} isDevnet />)
    expect(devnetPools).not.toContain('Pays rewards on this devnet')
    expect(lead(devnetPools)).toBe(`${copy} and waits 1 epoch between moves.`)
    const el = document.createElement('div')
    el.innerHTML = devnetPools
    expect(el.querySelectorAll('.simtag')).toHaveLength(1)
    const subtitle = el.querySelector('.tablenote')
    expect(subtitle?.textContent).toBe('Simulated Saturation and return.')
    expect(subtitle?.nextElementSibling?.classList.contains('tablewrap')).toBe(true)
    expect(el.querySelectorAll('.pools tbody tr[data-producing="true"]')).toHaveLength(1)
    const idle = el.querySelector('.pools tbody tr[data-producing="false"].is-idle')
    expect(idle?.querySelector('.col-return')?.textContent).toBe('–')
  })

  it('skips idle pools in the order and keeps their ineligibility reason accessible', () => {
    const reason = '2 of last 2 epochs without blocks'
    const current: Pool = { ...POOL_GRADA, producing: true }
    const idle: Pool = { ...current, id: 'idle', producing: false, health: 'ineligible', ineligibleReason: reason }
    const stopped: Pool = { ...current, id: 'stopped', producing: undefined, health: 'ineligible', ineligibleReason: reason }
    const pools = [idle, { ...current, id: 'first' }, { ...idle, id: 'also-idle' }, stopped, current, { ...current, id: 'third' }]
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(<PoolsTable pools={pools} currentId={current.id} />)

    expect(el.querySelector('.is-current .col-order .current-dot')).not.toBeNull()
    const alternates = [...el.querySelectorAll('.pools tbody tr:not(.is-current)')]
    expect(alternates.map((row) => row.querySelector('.col-order')?.textContent)).toEqual(['–', '1', '–', '2', '3'])
    expect(el.querySelector('.is-idle .col-order .order-n')).toBeNull()

    const idleStatus = alternates[0]?.querySelector('.col-status')
    expect(idleStatus?.querySelector('.sr-only')?.textContent).toBe(reason)
    expect(idleStatus?.getAttribute('title')).toBe(reason)
    expect(idleStatus?.querySelector('.chip')?.textContent).toBe('No blocks')
    expect(alternates[1]?.querySelector('.col-status .chip')?.textContent).not.toBe('No blocks')
    expect(idleStatus?.querySelector('.cell-sub')).toBeNull()
    const stoppedStatus = alternates[3]?.querySelector('.col-status')
    expect(stoppedStatus?.querySelector('.cell-sub')?.textContent).toBe(reason)
    expect(stoppedStatus?.querySelector('.chip')?.textContent).toBe('Ineligible')
    expect(stoppedStatus?.querySelector('.sr-only')).toBeNull()
  })

  it.each([null, { ...OUTSIDE_POOL, id: '', ticker: 'None', name: 'Not delegated' }])('uses a single neutral status when not delegated (%s)', (pool) => {
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(
      <NoAccount session={SESSION_PREPROD} groups={[GROUP]} actions={NOOP_ACTIONS}
        delegation={{ pool, checkedAt: new Date().toISOString(), currentEpoch: 275 }} />,
    )
    expect(el.querySelector('.chip-neutral')?.textContent).toBe('Not delegated')
    expect(el.textContent?.match(/Not delegated/g)).toHaveLength(1)
    expect(el.querySelector('.verdict')).toBeNull()
  })

  it('shows simulated saturation in the no-account pool facts on devnet only', () => {
    const el = document.createElement('div')
    const delegation = { pool: POOL_GRADA, checkedAt: new Date().toISOString(), currentEpoch: 275 }
    const render = (isDevnet: boolean) => renderToStaticMarkup(
      <NoAccount session={SESSION_PREPROD} groups={[GROUP]} actions={NOOP_ACTIONS} delegation={delegation} isDevnet={isDevnet} />,
    )
    el.innerHTML = render(true)
    expect(el.querySelector('.facts dt .simtag')?.parentElement?.textContent).toBe('Saturation Simulated')
    expect(render(false)).not.toContain('simtag')
  })

  it('keeps the warning when the wallet delegates to a retiring pool', () => {
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(
      <NoAccount session={SESSION_PREPROD} groups={[GROUP]} actions={NOOP_ACTIONS}
        delegation={{ pool: { ...POOL_GRADA, health: 'retiring', retiringEpoch: 280 },
          checkedAt: new Date().toISOString(), currentEpoch: 275 }} />,
    )
    expect(el.querySelector('.verdict-retiring')?.textContent).toContain('Retires in epoch 280.')
  })

  it('describes the reward estimate and uses the account minimum fee', () => {
    const withoutRewards = makeAccount()
    const rewardsPage = (account: Account) => renderToStaticMarkup(<RewardsPage account={account} activity={[]} actions={NOOP_ACTIONS} />)
    expect(rewardsPage(withoutRewards)).not.toContain('Withdrawal estimate')
    expect(rewardsPage(withoutRewards)).toContain('First rewards in 3 to 4 epochs.')

    const account = makeAccount({ rewardsLovelace: 8_000_000n, minFeeLovelace: 1_230_000n,
      advice: { action: 'move', to: POOL_GRADA, reason: 'Fixture move.', epoch: 275 } })
    const html = rewardsPage(account)
    expect(html).toContain('Withdrawal estimate')
    expect(html).toContain('Before network fee')
    expect(html).toContain('After Vigil fee')
    expect(html).toContain('5% of the rewards you withdraw, never below 1.230000 ADA.')
    expect(html).toContain('after the minimum Vigil fee')
    expect(rewardsPage({ ...account, rewardsLovelace: 50_000_000n })).toContain('after the 5% Vigil fee')
    expect(renderToStaticMarkup(<AccountPage session={SESSION_PREPROD} account={account} actions={NOOP_ACTIONS} />))
      .toContain('5% of withdrawn rewards, minimum 1.230000 ADA')
    const overview = renderToStaticMarkup(<OverviewPage session={SESSION_PREPROD} account={account} activity={[]} actions={NOOP_ACTIONS} />)
    expect(overview).toContain('No published moves yet.')
    expect(overview).toContain('For 3 to 4 epochs, rewards may still come from the previous pool.')
  })

  it('distinguishes rewards and ADA withdrawals, including by accessible name', () => {
    const account = makeAccount({ rewardsLovelace: 50_000_000n })
    const overview = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={account} activity={[]} actions={NOOP_ACTIONS} />,
    )
    const rewards = renderToStaticMarkup(<RewardsPage account={account} activity={[]} actions={NOOP_ACTIONS} />)
    const el = document.createElement('div')
    el.innerHTML = overview
    expect(el.querySelector('button[aria-label="Withdraw rewards"]')?.textContent).toBe('Withdraw')
    expect(overview).toContain('>Withdraw ADA</button>')
    el.innerHTML = rewards
    expect(el.querySelector('button[aria-label="Withdraw rewards"]')?.textContent).toBe('Withdraw')
    expect(rewards).toContain('Vigil fee (5%)')
  })

  it('uses the only named group without a picker', () => {
    const named = { ...GROUP, id: 'green', name: 'Green' }
    const el = document.createElement('div')
    el.innerHTML = renderToStaticMarkup(<NoAccount session={SESSION_PREPROD} groups={[named]} actions={NOOP_ACTIONS}
      delegation={{ pool: null, checkedAt: new Date().toISOString(), currentEpoch: 275 }} />)
    expect(el.querySelector('.poolmode dd')?.textContent).toBe('Green')
    expect(el.querySelector('fieldset.groups')).toBeNull()
    expect(el.textContent).not.toContain('Choose a pool group')
    expect(el.textContent).not.toContain('Automatic')
  })

  it('never renders setup for a loading, failed, or closed account', () => {
    const common = { setup: SETUP_PREPROD, pageId: 'overview' as const, session: SESSION_PREPROD,
      groupsLoad: { state: 'ready' as const, groups: [GROUP] }, actions: NOOP_ACTIONS,
      providerOpen: false, onOpenProvider: () => {}, onProviderSaved: () => {},
      onRetryGroups: () => {}, onRetryAccount: () => {}, onDisconnect: () => {} }
    const render = (load: Parameters<typeof AppScreen>[0]['load']) => renderToStaticMarkup(<AppScreen {...common} load={load} />)
    expect(render({ state: 'loading' })).not.toContain('Open a Vigil account')
    const failed = render({ state: 'error', message: 'fixture error' })
    expect(failed).toContain('Could not load your account')
    expect(failed).not.toContain('Open a Vigil account')
    const closed = render({ state: 'ready', data: { groups: [GROUP], activity: [], account: makeAccount({ status: 'closed' }) } })
    expect(closed).toContain('Your account is closed')
    expect(closed).toContain('Withdraw ADA')
    expect(closed).not.toContain('Open a Vigil account')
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
      expect(container.querySelector('.poolmode dd')?.textContent).toBe('Choose a pool group')
      expect(container.textContent).toContain('Choose a pool group to continue.')
      expect(container.querySelector('input[name="group"]:checked')).toBeNull()
      expect(open().disabled).toBe(true)
      await select(0)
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

  it('picks the best eligible start pool and leaves idle pools out of return and next-pool displays', () => {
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
    expect(startPool(coreGroup)?.ticker).toBe('NORTH')
    const northTie = { ...north, annualisedReturn: tide.annualisedReturn }
    expect(startPool({ ...coreGroup, pools: [northTie, tide] })).toBe(northTie)
    expect(startPool({ ...coreGroup, pools: [tide, northTie] })).toBe(tide)
    expect(startPool({ ...coreGroup, pools: [{ ...north, annualisedReturn: Number.NaN }] })).toBeUndefined()
    const stoppedTide: Pool = { ...tide, health: 'ineligible', simState: 'stopped' }
    expect(startPool({ ...coreGroup, pools: [stoppedTide, north] })).toBe(north)
    expect(startPool({ ...coreGroup, pools: [stoppedTide] })).toBeUndefined()
    expect(startPool(greenGroup)?.ticker).toBe('REEF')

    // Idle return has no sparkline or synthetic 0.00%. Incident controls are covered in DevnetPanel.test.tsx.
    const tableHtml = renderToStaticMarkup(<PoolsTable pools={[north, nonProducingKelp]} currentId={north.id} />)
    const table = document.createElement('div')
    table.innerHTML = tableHtml
    const idle = table.querySelector('.is-idle .col-return')
    expect(tableHtml).not.toContain('Simulate state for KELP')
    expect(tableHtml).toContain('2 of last 2 epochs without blocks')
    expect(idle?.querySelector('[aria-label="No recent return data"]')?.textContent).toBe('–')
    expect(idle?.querySelector('svg')).toBeNull()
    expect(tableHtml).not.toContain('0.00%')

    // No incident card when an account sits on a non-producing pool.
    const kelpAcc = makeAccount({ group: coreGroup, pool: nonProducingKelp })
    const kelpOverview = renderToStaticMarkup(
      <OverviewPage
        session={SESSION_PREPROD}
        account={kelpAcc}
        activity={[]}
        actions={NOOP_ACTIONS}
        isDevnet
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

describe('shell chrome', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    localStorage.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mount({ setup = SETUP_PREPROD, session = SESSION_PREPROD as WalletSession | null, account = null as Account | null | Promise<Account | null>, compact = false, groups = [GROUP], walletPool = POOL_GRADA, delegationError = undefined as Error | undefined } = {}) {
    const media = new EventTarget()
    Object.assign(media, { matches: compact })
    vi.stubGlobal('matchMedia', () => media)
    vi.spyOn(api, 'getSetupStatus').mockReturnValue(setup)
    vi.spyOn(api, 'ensureReady').mockResolvedValue(setup)
    vi.spyOn(api, 'getSession').mockResolvedValue(session)
    vi.spyOn(api, 'getPendingTx').mockResolvedValue(null)
    vi.spyOn(api, 'getGroups').mockResolvedValue(groups)
    vi.spyOn(api, 'getAccount').mockImplementation(async () => account)
    vi.spyOn(api, 'getActivity').mockResolvedValue([])
    const delegation = vi.spyOn(api, 'getDelegation')
    if (delegationError) delegation.mockRejectedValue(delegationError)
    else delegation.mockResolvedValue({ pool: walletPool, currentEpoch: 275, checkedAt: new Date().toISOString() })
    vi.spyOn(api, 'getEpochTiming').mockResolvedValue(null)
    await act(async () => root.render(<AppShell />))
    return media
  }

  const noProvider = { ...SETUP_PREPROD, hasProvider: false, providerLabel: null }

  it('asks only for a Demeter key on preprod and connects with a valid, trimmed key', async () => {
    await mount({ setup: noProvider, session: null })
    const card = container.querySelector('main .card')!
    expect(card.querySelector('h2')?.textContent).toBe('Connect to preprod')
    expect(card.textContent).toContain('Your key is saved in this browser and sent only to Demeter.')
    expect(card.querySelectorAll('input')).toHaveLength(1)
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    const input = card.querySelector('input')!
    expect(card.querySelector('label')?.htmlFor).toBe(input.id)
    expect(card.querySelector('label')?.textContent).toBe('Demeter API key')
    expect(input.type).toBe('password')
    expect(input.placeholder).toBe('Paste your key')
    expect(card.textContent).toContain('No key? Koios works without one, under Other providers.')
    expect(card.textContent).toContain('For the full local demo, run just dev.')
    expect(card.querySelector('code')?.textContent).toBe('just dev')
    const connect = card.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(connect.textContent).toBe('Connect')
    await act(async () => connect.click())
    expect(card.querySelector('[role="alert"]')?.textContent).toContain('Enter a Demeter API key.')
    input.value = 'bad.key'
    await act(async () => connect.click())
    expect(card.querySelector('[role="alert"]')?.textContent).toContain('Paste the API key from your Demeter port.')
    expect(loadStoredProvider()).toBeNull()
    expect(api.getGroups).not.toHaveBeenCalled()

    vi.mocked(api.ensureReady!).mockResolvedValue({ ...SETUP_PREPROD, providerLabel: 'Demeter' })
    input.value = '  dmtr_test_placeholder  '
    await act(async () => connect.click())
    expect(loadStoredProvider()).toEqual({ kind: 'demeter', apiKey: 'dmtr_test_placeholder' })
    expect(api.getGroups).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('Connect to preprod')
  })

  it('opens Other providers and connects to public Koios with both fields blank', async () => {
    await mount({ setup: noProvider, session: null })
    const other = container.querySelector<HTMLButtonElement>('main button[aria-haspopup="dialog"]')!
    expect(other.textContent).toBe('Other providers')
    expect(other.getAttribute('aria-expanded')).toBe('false')
    await act(async () => other.click())
    expect(other.getAttribute('aria-expanded')).toBe('true')
    const dialog = container.querySelector('[role="dialog"]')!
    const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Demeter', 'Blockfrost', 'Koios'])
    await act(async () => tabs[1]!.click())
    expect(dialog.querySelector('#bf-project-id')).not.toBeNull()
    await act(async () => tabs[2]!.click())
    expect(dialog.querySelector<HTMLInputElement>('#koios-token')?.value).toBe('')
    expect(dialog.querySelector<HTMLInputElement>('#koios-url')?.value).toBe('')
    vi.mocked(api.ensureReady!).mockResolvedValue(SETUP_PREPROD)
    await act(async () => dialog.querySelector<HTMLButtonElement>('.btn-primary')!.click())
    expect(loadStoredProvider()).toEqual({ kind: 'koios' })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(api.getGroups).toHaveBeenCalledOnce()
  })

  it.each(['Blockfrost', 'Koios'])('skips setup and opens settings on the saved %s tab', async (providerLabel) => {
    saveStoredProvider(providerLabel === 'Koios' ? { kind: 'koios' } : { kind: 'blockfrost', projectId: 'preprod_test_placeholder' })
    await mount({ setup: { ...SETUP_PREPROD, providerLabel }, session: null })
    expect(container.textContent).not.toContain('Connect to preprod')
    await act(async () => container.querySelector<HTMLButtonElement>('.mainbar-provider button')!.click())
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(providerLabel)
  })

  it.each([true, false])('shows the existing group and offers a user-triggered Close action for core = %s', (automatic) => {
    const group = automatic ? GROUP : { ...GROUP, id: 'green', name: 'Green' }
    const tx = vi.fn()
    act(() => root.render(<AccountPage session={SESSION_PREPROD} account={makeAccount({ group })} actions={{ ...NOOP_ACTIONS, tx }} />))
    const groupRow = [...container.querySelectorAll('.kv > div')].find((r) => r.querySelector('dt')?.textContent === 'Pool group')
    expect(groupRow?.querySelector('dd')?.textContent).toBe(automatic ? 'Core · Automatic' : 'Green')
    expect(container.querySelector('.tx-details dd.mono')?.textContent).toBe(group.id)
    const disclosure = [...container.querySelectorAll<HTMLDetailsElement>('details.tx-details')]
      .find((d) => d.querySelector('summary')?.textContent === 'Change pool group')!
    expect(disclosure.querySelectorAll('ol li')).toHaveLength(4)
    expect(disclosure.textContent).toContain('It cannot be switched in place.')
    expect(tx).not.toHaveBeenCalled()
    act(() => { disclosure.open = true; disclosure.querySelector('button')!.click() })
    expect(tx).toHaveBeenCalledExactlyOnceWith('close')
  })

  it('defaults to core even when it is second, then lets a wallet review a named group and go back in one press', async () => {
    const north: Pool = { ...POOL_GRADA, id: 'north', ticker: 'NORTH', annualisedReturn: 0.04 }
    const tide: Pool = { ...POOL_GRADA, id: 'tide', ticker: 'TIDE', annualisedReturn: 0.03 }
    const reef: Pool = { ...POOL_GRADA, id: 'reef', ticker: 'REEF' }
    const core = { ...GROUP, id: ' CoRe ', pools: [tide, north] }
    const green = { ...GROUP, id: 'green', name: 'Green', pools: [reef] }
    vi.spyOn(api, 'buildTx').mockResolvedValue({ networkFeeLovelace: 200_000n })
    const submitOpen = vi.spyOn(api, 'open')
    await mount({ groups: [green, core], walletPool: tide })
    const byButton = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!
    const row = (label: string) => [...container.querySelectorAll('.dialog .kv > div')]
      .find((entry) => entry.querySelector('dt')?.textContent === label)?.querySelector('dd')?.textContent
    const mode = () => container.querySelector('.poolmode dd')?.textContent
    const start = () => container.querySelector('.startnote')?.textContent
    const open = async () => { await act(async () => byButton('Open account').click()) }
    const close = async () => { await act(async () => container.querySelector<HTMLButtonElement>('.dialog-head button')!.click()) }

    expect(mode()).toBe('Automatic')
    expect(start()).toContain('Your account would start in NORTH')
    expect(byButton('Choose a pool group').getAttribute('aria-expanded')).toBe('false')
    await open()
    expect(row('Pools')).toBe('Automatic')
    expect(row('Starts in')).toContain('NORTH')
    const poolRow = container.querySelector('.dialog .tx-start-pool')
    expect(poolRow?.querySelector('dt')?.textContent).toBe('Starts in')
    expect(poolRow?.querySelector('.tx-start-pool-name')?.textContent).toBe(north.name)
    expect(poolRow?.querySelector('.tx-start-pool-name')?.hasAttribute('aria-hidden')).toBe(false)
    expect(poolRow?.querySelector('.chip')?.textContent).toBe('Healthy')
    expect(container.querySelector('.dialog details')?.textContent).toContain("Pool group: Core · 2 pools, Vigil's default group.")
    await close()
    await act(async () => byButton('Choose a pool group').click())
    expect(byButton('Choose a pool group').getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('fieldset.groups label strong')?.textContent).toBe('Automatic')
    const radios = container.querySelectorAll<HTMLInputElement>('fieldset.groups input')
    await act(async () => radios[1]!.click())
    expect(mode()).toBe('Green')
    expect(start()).toContain('Your account would start in REEF')
    await open()
    expect(row('Pools')).toBe('Green · 1 pool')
    expect(row('Starts in')).toContain('REEF')
    await close()
    await act(async () => byButton('Back to Automatic').click())
    expect(mode()).toBe('Automatic')
    expect(start()).toContain('Your account would start in NORTH')
    expect(byButton('Choose a pool group').getAttribute('aria-expanded')).toBe('false')
    expect(submitOpen).not.toHaveBeenCalled()
  })

  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
    return { promise, resolve, reject }
  }

  async function press(label: string, scope = '.dialog') {
    const button = [...container.querySelectorAll<HTMLButtonElement>(`${scope} button`)]
      .find((candidate) => candidate.textContent?.trim() === label)
    expect(button, label).toBeDefined()
    expect(button!.disabled, label).toBe(false)
    await act(async () => button!.click())
  }

  it('keeps public wallet delegation independent of a slow account read', async () => {
    const account = deferred<Account>()
    await mount({ account: account.promise })
    expect(api.getDelegation).toHaveBeenCalledExactlyOnceWith(SESSION_PREPROD)
    await act(async () => account.resolve(makeAccount()))
  })

  it('queries the devnet wallet stake key only after finding no account, including after reclaim', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'invalidateCache').mockImplementation(() => {})
    const poll = () => act(async () => vi.advanceTimersByTimeAsync(8_000))
    const initial = deferred<Account | null>()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, account: initial.promise })
    expect(api.getDelegation).not.toHaveBeenCalled()
    await act(async () => initial.resolve(null))
    expect(api.getDelegation).toHaveBeenCalledExactlyOnceWith(SESSION_PREPROD)
    expect(container.querySelector('.poolhead-ticker')?.textContent).toBe('GRADA')

    vi.mocked(api.getAccount)
      .mockResolvedValueOnce(makeAccount({ currentEpoch: 276 }))
      .mockResolvedValueOnce(makeAccount({ status: 'closed' }))
    await poll()
    expect(container.querySelector('.epochbar-number')?.textContent).toBe('Epoch 276')
    await poll()
    expect(api.getAccount).toHaveBeenCalledTimes(3)
    expect(api.getDelegation).toHaveBeenCalledTimes(1)

    const wallet = deferred<Awaited<ReturnType<typeof api.getDelegation>>>()
    vi.mocked(api.getDelegation).mockReturnValueOnce(wallet.promise)
    await poll() // Reclaimed. Show the actions without waiting on the wallet stake key.
    expect(api.getDelegation).toHaveBeenCalledTimes(2)
    expect(container.querySelector('.page')?.textContent).toContain('Checking wallet delegation.')
    expect(container.querySelector('.page')?.textContent).toContain('Open a Vigil account')
    await poll()
    expect(api.getAccount).toHaveBeenCalledTimes(5)
    expect(api.getDelegation).toHaveBeenCalledTimes(3)
    await act(async () => wallet.reject(new Error('TimeoutError')))
    expect(container.querySelector('.poolhead-ticker')?.textContent).toBe('GRADA')
  })

  it('warns above collapsed devnet tools and pauses the countdown until the indexer recovers', async () => {
    vi.useFakeTimers()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, session: null })
    const tick = async (indexerState?: 'starting' | 'ok' | 'stalled' | 'unreachable' | 'catchingUp') => {
      vi.mocked(api.getEpochTiming!).mockResolvedValue({
        epoch: 100, epochSlot: 59, epochLengthSec: 60, observedAtMs: Date.now(), indexerState,
      })
      await act(async () => vi.advanceTimersByTimeAsync(5_000))
    }
    await tick() // Older services do not send indexer state.
    expect(container.querySelector('.epochbar-left')).not.toBeNull()
    await tick('starting')
    expect(container.querySelector('.banner')).toBeNull()
    expect(container.querySelector('.epochbar-left')).toBeNull()
    await tick('ok')
    expect(container.querySelector('.epochbar-left')).not.toBeNull()
    for (const status of ['stalled', 'unreachable'] as const) {
      await tick(status)
      expect(container.querySelector('.devtools-tab')?.getAttribute('aria-expanded')).toBe('false')
      expect(container.querySelector('.banner')?.textContent).toBe(`Local indexer ${status}. Run just devnet-recover-store.`)
      expect(container.querySelector('.epochbar-left')).toBeNull()
    }
    await tick('catchingUp')
    expect(container.querySelector('.banner')).toBeNull()
    expect(container.querySelector('.epochbar-left')).toBeNull()
    await tick('ok')
    expect(container.querySelector('.banner')).toBeNull()
    expect(container.querySelector('.epochbar-left')).not.toBeNull()
  })

  it('does not let a delayed delegation rewind the clock or restore an alert after a healthy poll', async () => {
    vi.useFakeTimers()
    const initial = deferred<Account | null>()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, account: initial.promise })
    const pending = deferred<Awaited<ReturnType<typeof api.getDelegation>>>()
    vi.mocked(api.getDelegation).mockReturnValueOnce(pending.promise)
    await act(async () => initial.resolve(null))
    const timing = { epoch: 100, epochSlot: 59, epochLengthSec: 60, observedAtMs: Date.now() }
    vi.mocked(api.getEpochTiming!).mockResolvedValue({ ...timing, epoch: 103, epochSlot: 15, indexerState: 'ok' })
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    await act(async () => pending.resolve({
      pool: null, currentEpoch: 100, checkedAt: new Date().toISOString(),
      epochTiming: { ...timing, indexerState: 'stalled' },
    }))
    expect(container.querySelector('.banner')).toBeNull()
    expect(container.querySelector('.epochbar-number')?.textContent).toBe('Epoch 103')
    expect(container.querySelector('.epochbar-left')).not.toBeNull()
  })

  it('lets slow devnet refreshes finish, shows their failures and recovers on a later poll', async () => {
    vi.useFakeTimers()
    const invalidations = vi.spyOn(api, 'invalidateCache').mockImplementation(() => {})
    const initial = deferred<Account>()
    const timeout = deferred<Account>()
    const recovery = deferred<Account>()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, account: initial.promise })
    vi.mocked(api.getSession).mockImplementation(async () => ({ ...SESSION_PREPROD }))
    vi.mocked(api.getAccount).mockReturnValueOnce(timeout.promise).mockReturnValueOnce(recovery.promise)
    const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
    await advance(10_000) // The first poll must not evict the initial read.
    expect(api.getSession).toHaveBeenCalledTimes(1)
    expect(invalidations).not.toHaveBeenCalled()
    await act(async () => initial.resolve(makeAccount()))
    expect(container.querySelector('.walletbtn-staked')).not.toBeNull()

    await advance(6_000) // Poll at 16s. Its timeout arrives after the 24s tick.
    await advance(15_000)
    expect(api.getAccount).toHaveBeenCalledTimes(2)
    expect(invalidations).toHaveBeenCalledTimes(1)
    await act(async () => timeout.reject(new Error('TimeoutError')))
    expect(api.getDelegation).not.toHaveBeenCalled()
    expect(container.querySelector('.page')?.textContent).toContain('Could not load your account')

    await advance(1_000) // Poll at 32s.
    await advance(10_000)
    await act(async () => recovery.resolve(makeAccount()))
    expect(api.getAccount).toHaveBeenCalledTimes(3)
    expect(invalidations).toHaveBeenCalledTimes(2)
    expect(container.querySelector('.walletbtn-staked')).not.toBeNull()
    expect(container.querySelector('.page')?.textContent).not.toContain('Could not load your account')
  })

  it.each(['wallet', 'account'])('lets manual retry supersede the poll waiting on the %s', async (stage) => {
    vi.useFakeTimers()
    vi.spyOn(api, 'invalidateCache').mockImplementation(() => {})
    const first = deferred<Account>()
    const oldWallet = deferred<WalletSession>()
    const oldAccount = deferred<Account>()
    const retry = deferred<Account>()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, account: first.promise })
    await act(async () => first.reject(new Error('TimeoutError')))
    if (stage === 'wallet') vi.mocked(api.getSession).mockReturnValueOnce(oldWallet.promise)
    else vi.mocked(api.getAccount).mockReturnValueOnce(oldAccount.promise)
    vi.mocked(api.getAccount).mockReturnValueOnce(retry.promise)
    await act(async () => vi.advanceTimersByTimeAsync(16_000))
    expect(api.getSession).toHaveBeenCalledTimes(2)
    await press('Try again', '.page')
    await act(async () => {
      oldWallet.resolve(SESSION_MAINNET)
      oldAccount.resolve(makeAccount())
    })
    await act(async () => vi.advanceTimersByTimeAsync(8_000))
    expect(api.getSession).toHaveBeenCalledTimes(2)
    expect(container.querySelector('.walletbtn-skeleton')).not.toBeNull()
    expect(container.querySelector('.banner')).toBeNull()
    await act(async () => retry.resolve(makeAccount()))
    expect(container.querySelector('.walletbtn-staked')).not.toBeNull()
  })

  it('does not invalidate or restart account reads when a poll returns after unmount', async () => {
    vi.useFakeTimers()
    const invalidations = vi.spyOn(api, 'invalidateCache').mockImplementation(() => {})
    const wallet = deferred<WalletSession>()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, account: makeAccount() })
    vi.mocked(api.getSession).mockReturnValueOnce(wallet.promise)
    await act(async () => vi.advanceTimersByTimeAsync(8_000))
    await act(async () => root.render(null))
    await act(async () => wallet.resolve(SESSION_PREPROD))
    expect(api.getSession).toHaveBeenCalledTimes(2)
    expect(api.getAccount).toHaveBeenCalledTimes(1)
    expect(invalidations).not.toHaveBeenCalled()
  })

  it('retains a verified wallet on a transient poll failure but clears it on disconnect', async () => {
    vi.useFakeTimers()
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, account: makeAccount() })
    vi.mocked(api.getSession).mockRejectedValueOnce(new Error('TimeoutError')).mockResolvedValueOnce(null)
    await act(async () => vi.advanceTimersByTimeAsync(8_000))
    expect(container.querySelector<HTMLButtonElement>('button.walletbtn')?.title).toBe('Wallet: 50.000000 ADA')
    await act(async () => vi.advanceTimersByTimeAsync(8_000))
    expect(api.getSession).toHaveBeenLastCalledWith({ restore: false })
    expect(container.querySelector('button.walletbtn')).toBeNull()
    expect(container.querySelector('.connectpanel')).not.toBeNull()
  })

  it('selects Max after a confirmed close even when the account still reads open', async ({ onTestFinished }) => {
    vi.useFakeTimers()
    const originalUrl = window.location.href
    onTestFinished(() => window.history.replaceState(null, '', originalUrl))
    window.history.replaceState(null, '', '/app/account')
    const build = vi.spyOn(api, 'buildTx').mockResolvedValue({ networkFeeLovelace: 200_000n })
    vi.spyOn(api, 'close').mockResolvedValue({ txHash: 'ab'.repeat(32) })
    vi.spyOn(api, 'awaitConfirmation').mockResolvedValue(undefined)
    await mount({ account: makeAccount() })
    await press('Withdraw ADA', '.page')
    expect(container.querySelector<HTMLInputElement>('.dialog #amount')?.value).toBe('')
    await act(async () => container.querySelector<HTMLButtonElement>('.dialog-head button')!.click())

    await press('Close account', '.page')
    await act(async () => vi.advanceTimersByTimeAsync(0))
    await press('Close account')
    expect(container.querySelector('.dialog h3')?.textContent).toBe('Your account is closed')
    await press('Withdraw 200.000000 ADA')
    expect(container.querySelector<HTMLInputElement>('.dialog #amount')?.value).toBe('200.000000')
    await act(async () => vi.advanceTimersByTimeAsync(350))
    expect(build).toHaveBeenLastCalledWith('reclaim', { lovelace: 'all' })
    expect(container.querySelector<HTMLButtonElement>('.dialog-foot .btn-primary')?.disabled).toBe(false)
  })

  async function setupOpening() {
    vi.useFakeTimers()
    const build = vi.spyOn(api, 'buildTx').mockResolvedValue({ networkFeeLovelace: 200_000n })
    const open = vi.spyOn(api, 'open').mockResolvedValue({ txHash: 'ab'.repeat(32) })
    const deposit = vi.spyOn(api, 'deposit').mockResolvedValue({ txHash: 'cd'.repeat(32) })
    const confirm = vi.spyOn(api, 'awaitConfirmation').mockResolvedValue(undefined)
    vi.spyOn(api, 'invalidateCache').mockImplementation(() => {})
    await mount()
    await press('Open account', '.page')
    await act(async () => vi.advanceTimersByTimeAsync(0))
    return {
      confirmOpen: async () => {
        await press('Open account')
        expect(open).toHaveBeenCalledExactlyOnceWith('core', POOL_GRADA.id)
        expect(confirm).toHaveBeenCalledExactlyOnceWith('ab'.repeat(32))
        expect(container.querySelector('.dialog')?.textContent).toContain('Your Vigil account is open')
      },
      expectNoDeposit: () => {
        expect(build.mock.calls.map(([kind]) => kind)).toEqual(['open'])
        expect(deposit).not.toHaveBeenCalled()
      },
    }
  }

  it('continues from confirmed Open while the wallet stake read is slow and then times out', async () => {
    const { confirmOpen, expectNoDeposit } = await setupOpening()
    const account = makeAccount({ lovelace: 0n, stakedLovelace: 0n })
    const pendingDelegation = deferred<Awaited<ReturnType<typeof api.getDelegation>>>()
    vi.mocked(api.getDelegation).mockReturnValueOnce(pendingDelegation.promise)
    vi.mocked(api.getAccount).mockResolvedValue(account)
    await confirmOpen()
    const pendingAccount = deferred<Account>()
    vi.mocked(api.getAccount).mockReturnValueOnce(pendingAccount.promise)
    await press('Deposit ADA')
    expect(container.querySelector('.dialog')?.textContent).toContain('Checking account')
    expect(container.querySelector('#amount')).toBeNull()
    await act(async () => pendingDelegation.reject(new Error('TimeoutError')))
    expect(container.querySelector('.page')?.textContent).not.toContain('Could not load your account')
    expect(container.querySelector('.dialog')?.textContent).toContain('Checking account')
    await act(async () => pendingAccount.resolve(account))
    expect(api.getSession).toHaveBeenLastCalledWith({ restore: false })
    expect(container.querySelector<HTMLInputElement>('.dialog #amount')?.value).toBe('')
    expectNoDeposit()
  })

  it('keeps Try again available if the wallet balance fails after the confirmed account check', async () => {
    const { confirmOpen, expectNoDeposit } = await setupOpening()
    vi.mocked(api.getAccount).mockResolvedValue(makeAccount())
    await confirmOpen()
    const sessions = vi.mocked(api.getSession).mockClear().mockRejectedValueOnce(new Error('TimeoutError'))
    await press('Deposit ADA')
    expect(container.querySelector('.dialog')?.textContent).toContain('Could not check your wallet balance.')
    expect(container.querySelector('.dialog #amount')).toBeNull()
    await press('Try again')
    expect(sessions.mock.calls).toEqual([[{ restore: false }], [{ restore: false }]])
    expect(container.querySelector<HTMLInputElement>('.dialog #amount')?.value).toBe('')
    expect(api.open).toHaveBeenCalledTimes(1)
    expectNoDeposit()
  })

  it('keeps a confirmed opening actionable after required reads fail or return the wrong account', async () => {
    const { confirmOpen, expectNoDeposit } = await setupOpening()
    vi.mocked(api.getAccount).mockResolvedValueOnce(null)
    await confirmOpen()
    expect(container.querySelector('.page')?.textContent).toContain('Could not load your account')
    expect(container.querySelector('.page')?.textContent).not.toContain('Open a Vigil account')
    vi.mocked(api.getAccount)
      .mockRejectedValueOnce(new Error(demeterAuthErrorMessage('preprod')))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeAccount({ group: { ...GROUP, id: 'green' } }))
      .mockResolvedValueOnce(makeAccount())
    await press('Deposit ADA')
    expect(container.querySelector('.dialog')?.textContent).toContain('Check the key in provider settings.')
    for (let attempt = 0; attempt < 2; attempt++) {
      await press('Try again')
      expect(container.querySelector('.dialog')?.textContent).toContain('Your new account is not visible yet.')
      expect(container.querySelector('#amount')).toBeNull()
    }
    await press('Try again')
    expect(container.querySelector<HTMLInputElement>('.dialog #amount')?.value).toBe('')
    expectNoDeposit()
  })

  it('bounds a stuck lookup and ignores late results after timeout and cancellation', async () => {
    const { confirmOpen, expectNoDeposit } = await setupOpening()
    await confirmOpen()
    const first = deferred<Account>()
    const second = deferred<Account>()
    vi.mocked(api.getAccount).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await press('Deposit ADA')
    await act(async () => vi.advanceTimersByTimeAsync(CONFIRM_REFRESH_TIMEOUT_MS))
    expect(container.querySelector('.dialog')?.textContent).toContain('The account check timed out.')
    await press('Try again')
    await act(async () => first.resolve(makeAccount()))
    expect(container.querySelector('.dialog')?.textContent).toContain('Checking account')
    await press('Not now')
    await act(async () => second.resolve(makeAccount()))
    expect(container.querySelector('.dialog')).toBeNull()
    expectNoDeposit()
  })

  it.each([
    ['address', { ...SESSION_PREPROD, address: `${SESSION_PREPROD.address}-other` }],
    ['wallet', { ...SESSION_PREPROD, walletId: 'other-wallet' }],
    ['network', { ...SESSION_PREPROD, network: 'mainnet' }],
  ] as const)('does not continue a confirmed deposit after a change of %s', async (_part, next) => {
    const { confirmOpen, expectNoDeposit } = await setupOpening()
    await confirmOpen()
    const pendingAccount = deferred<Account>()
    vi.mocked(api.getAccount).mockReturnValueOnce(pendingAccount.promise)
    await press('Deposit ADA')
    vi.mocked(api.getSession).mockResolvedValue(next)
    await act(async () => pendingAccount.resolve(makeAccount()))
    expect(container.querySelector('.dialog')).toBeNull()
    if (next.network === 'mainnet') expect(container.querySelector('.banner')?.textContent).toContain('Wallet is on Mainnet')
    expectNoDeposit()
  })

  it('leaves wallet delegation explicitly unknown when optional data fails', async () => {
    await mount({ delegationError: new Error(demeterAuthErrorMessage('preprod')) })
    expect(container.querySelector('.page')?.textContent).toContain('Wallet delegation unavailable.')
    expect(container.querySelector('.page')?.textContent).toContain('Check the key in provider settings.')
    expect(container.querySelector('.page')?.textContent).not.toContain('Not delegated')
    expect(container.querySelector('.page')?.textContent).toContain('Open a Vigil account')
  })

  it('shows separate balances sourced from account lovelace and wallet lovelace', async () => {
    localStorage.setItem('vigil.topbar.v1', JSON.stringify({ address: SESSION_PREPROD.address, hasAccount: true, stakedText: '9,500', width: 463 }))
    let resolveAccount!: (account: Account) => void
    await mount({ account: new Promise<Account>((resolve) => { resolveAccount = resolve }) })
    expect(api.getAccount).toHaveBeenCalled()
    expect(container.querySelector<HTMLElement>('.walletbtn-skeleton.has-account')?.style.width).toBe('463px')
    expect(container.querySelector('.walletbtn-bal')).toBeNull()
    await act(async () => resolveAccount(makeAccount({ lovelace: 9_500_123_456n, stakedLovelace: 10_000_000_000n })))
    expect(container.querySelector('.walletbtn-skeleton')).toBeNull()
    expect(container.querySelector('button.walletbtn')?.getAttribute('title')).toBe('Wallet: 50.000000 ADA')
    const staked = container.querySelector('.walletbtn-staked')!
    const wallet = container.querySelector('.walletbtn-bal')!
    expect(staked.querySelector('.walletbtn-label')?.textContent).toBe('Staked')
    expect(staked.querySelector('.walletbtn-amount')?.textContent).toBe('9,500 ADA')
    expect(staked.getAttribute('title')).toBe('9,500.123456 ADA')
    expect(wallet.querySelector('.walletbtn-label')?.textContent).toBe('Wallet')
    expect(wallet.querySelector('.walletbtn-amount')?.textContent).toBe('50.00 ADA')
    expect(wallet.getAttribute('title')).toBe('50.000000 ADA')
  })

  it.each([null, makeAccount({ status: 'closed', lovelace: 0n })])('supplies a phone-only wallet label with no open account (%s)', async (account) => {
    await mount({ account })
    expect(container.querySelector('.walletbtn-staked')).toBeNull()
    const wallet = container.querySelector('.walletbtn-bal')
    expect(wallet?.querySelector('.walletbtn-label-phone')?.textContent).toBe('Wallet')
    expect(wallet?.querySelector('.walletbtn-amount')?.textContent).toBe('50.00 ADA')
    expect(wallet?.getAttribute('title')).toBe('50.000000 ADA')
    expect(container.querySelector('.walletbtn-addr svg')).not.toBeNull()
  })

  it.each([makeAccount({ status: 'closed' }), makeAccount({ pool: { ...OUTSIDE_POOL, id: '' } })])('labels unstaked account ADA in the pill and menu', async (account) => {
    await mount({ account })
    const figure = container.querySelector('.walletbtn-staked')
    expect(figure?.querySelector('.walletbtn-label')?.textContent).toBe('In account')
    expect(figure?.getAttribute('title')).toBe('200.000000 ADA')
    act(() => container.querySelector<HTMLButtonElement>('.walletbtn')!.click())
    expect(container.querySelector('.menu-bal')?.textContent).toBe('In account200.000000 ADAIn wallet50.000000 ADA')
  })

  it('keeps a semantic phone title and the complete wallet amount text', async () => {
    await mount({ compact: true, session: { ...SESSION_PREPROD, lovelace: 10_000_000_000n } })
    const heading = container.querySelector('h1.mainbar-title')
    expect(heading?.textContent).toBe('Overview')
    expect(heading?.hasAttribute('aria-hidden')).toBe(false)
    const wallet = container.querySelector('.walletbtn-bal')
    expect(wallet?.querySelector('.walletbtn-amount')?.textContent).toBe('10,000 ADA')
    expect(wallet?.getAttribute('title')).toBe('10,000.000000 ADA')
  })

  it('moves a single badge between the brand and header without duplicating it', async () => {
    const media = await mount({ session: SESSION_MAINNET })
    expect(container.querySelectorAll('.netbadge')).toHaveLength(1)
    expect(container.querySelector('.side-brand .netbadge.is-wrong')?.textContent).toBe('Preprod')
    expect(container.querySelector('.banner')?.textContent).toContain('Wallet is on Mainnet. Switch it to Preprod.')
    act(() => {
      Object.assign(media, { matches: true })
      media.dispatchEvent(new Event('change'))
    })
    expect(container.querySelectorAll('.netbadge')).toHaveLength(1)
    expect(container.querySelector('.mainbar .mainbar-brand + .netbadge')?.textContent).toBe('Preprod')
  })

  it('names Devnet in both the wrong-network banner and card', async () => {
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, session: SESSION_MAINNET })
    expect(container.querySelector('.banner')?.textContent).toContain('Switch it to Devnet.')
    expect(container.textContent).toContain('Switch your wallet to Devnet')
  })

  it('labels a devnet deployment, even without a wallet', async () => {
    await mount({ setup: { ...SETUP_PREPROD, isDevnet: true }, session: null, compact: true })
    expect(container.querySelectorAll('.netbadge')).toHaveLength(1)
    expect(container.querySelector('.mainbar .netbadge')?.textContent).toBe('Devnet')
    expect(container.querySelector('.appfoot')?.textContent).toBe('About Vigil')
  })

  it('does not label a mainnet deployment', async () => {
    await mount({ setup: { ...SETUP_PREPROD, network: 'mainnet' }, session: null })
    expect(container.querySelector('.netbadge')).toBeNull()
    expect(container.querySelector('.appfoot')).toBeNull()
  })

  it('opens the named wallet menu, shows full balances, and restores focus on Escape', async () => {
    await mount({ account: makeAccount({ lovelace: 9_500_123_456n }) })
    const button = container.querySelector<HTMLButtonElement>('.walletbtn')!
    act(() => button.click())
    const menu = container.querySelector('[role="menu"][aria-label="Wallet"]')!
    expect(menu.querySelector('.menu-bal')?.textContent).toBe('Staked in Vigil9,500.123456 ADAIn wallet50.000000 ADA')
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['Copy address', 'View on explorer', 'Disconnect'])
    expect(document.activeElement?.textContent).toBe('Copy address')
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    expect(document.activeElement?.textContent).toBe('View on explorer')
    act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

})

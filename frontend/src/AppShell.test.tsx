import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_MIN_STAKE_LOVELACE } from 'vigil-off-chain'
import type { Account, Pool, PoolGroup, SetupStatus, WalletSession } from './api/types'
import { AppScreen } from './AppShell'
import { AccountPage, ActivityPage, OverviewPage, PoolsTable, type Actions } from './screens'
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
          isDemo={false}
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

  it('shows the minimum-stake notice on open accounts below 100 ADA and hides it at or above the floor', () => {
    const below = makeAccount({
      lovelace: DEFAULT_MIN_STAKE_LOVELACE - 1_000_000n,
      stakedLovelace: DEFAULT_MIN_STAKE_LOVELACE - 1_000_000n,
    })
    const belowHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={below} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(belowHtml).toContain(
      'Below 100 ADA Vigil does not move this account. It still earns with its current pool.',
    )

    const belowAccountHtml = renderToStaticMarkup(
      <AccountPage session={SESSION_PREPROD} account={below} actions={NOOP_ACTIONS} />,
    )
    expect(belowAccountHtml).toContain(
      'Below 100 ADA Vigil does not move this account. It still earns with its current pool.',
    )

    const above = makeAccount({
      lovelace: DEFAULT_MIN_STAKE_LOVELACE,
      stakedLovelace: DEFAULT_MIN_STAKE_LOVELACE,
    })
    const aboveHtml = renderToStaticMarkup(
      <OverviewPage session={SESSION_PREPROD} account={above} activity={[]} actions={NOOP_ACTIONS} />,
    )
    expect(aboveHtml).not.toContain('Below 100 ADA Vigil does not move this account')
  })

  it('uses network-aware explorer links in AddressAnatomy', () => {
    const mainnetHtml = renderToStaticMarkup(
      <AddressAnatomy address={SESSION_MAINNET.address} network="mainnet" />,
    )
    expect(mainnetHtml).toContain(`https://cardanoscan.io/address/${SESSION_MAINNET.address}`)
    expect(mainnetHtml).not.toContain('preprod.cardanoscan.io')
  })
})

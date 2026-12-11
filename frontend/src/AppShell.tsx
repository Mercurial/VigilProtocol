import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'
import { safeErrorMessage } from './api/provider'
import type {
  Account, ActivityItem, Delegation, EpochTiming, PendingTx, PoolGroup, SetupStatus, SimPoolState, TxKind, WalletSession,
} from './api/types'
import { ConnectDialog, ProviderDialog, TxDialog } from './dialogs'
import type { TxCtx } from './dialogs'
import { canOpenTxDialog, finalizeConfirmedTx } from './txDialogState'
import { explorerAddressUrl, explorerTxUrl, formatAda, networkName, shortHash, truncateMiddle } from './lib/format'
import { Link, usePath } from './router'
import {
  AccountPage, ActivityPage, Closed, ConnectPanel, LoadError, Loading, MissingProvider, NeedAccount,
  NoAccount, NotDeployed, OverviewPage, PoolsPage, RewardsPage, WrongNetwork, startPool,
} from './screens'
import type { Actions } from './screens'
import {
  Ada, Button, ExtLink, IconAccount, IconActivity, IconChevron, IconInfo, IconOverview, IconPools,
  IconRewards, Logo, Notice, Spinner, Toasts,
} from './ui'
import type { ToastItem } from './ui'

export interface AppData {
  delegation: Delegation
  groups: PoolGroup[]
  account: Account | null
  activity: ActivityItem[]
}
export type LoadState = { state: 'loading' } | { state: 'ready'; data: AppData } | { state: 'error'; message: string }
export type GroupsLoadState = { state: 'loading' } | { state: 'ready'; groups: PoolGroup[] } | { state: 'error'; message: string }
interface OpenDialog { kind: TxKind; ctx: TxCtx; key: number }

export type PageId = 'overview' | 'pools' | 'rewards' | 'activity' | 'account'
const NAV: { id: PageId; to: string; label: string; icon: typeof IconOverview }[] = [
  { id: 'overview', to: '/app', label: 'Overview', icon: IconOverview },
  { id: 'pools', to: '/app/pools', label: 'Pools', icon: IconPools },
  { id: 'rewards', to: '/app/rewards', label: 'Rewards', icon: IconRewards },
  { id: 'activity', to: '/app/activity', label: 'Activity', icon: IconActivity },
  { id: 'account', to: '/app/account', label: 'Account', icon: IconAccount },
]
const PENDING_TEXT: Record<TxKind, string> = {
  open: 'Opening your account',
  deposit: 'Deposit',
  withdraw: 'Withdrawal',
  reclaim: 'Move to your wallet',
  close: 'Closing your account',
}
const DONE_TEXT: Record<TxKind, string> = {
  open: 'Your Vigil account is open.',
  deposit: 'Deposit confirmed.',
  withdraw: 'Rewards withdrawn to your wallet.',
  reclaim: 'ADA moved to your wallet.',
  close: 'Your account is closed.',
}

export interface AppScreenProps {
  setup: SetupStatus
  pageId: PageId
  session: WalletSession | null | undefined
  load: LoadState
  groupsLoad: GroupsLoadState
  actions: Actions
  onOpenProvider: () => void
  onRetryGroups: () => void
  onRetryAccount: () => void
  onDisconnect: () => void
  onSetPoolState?: (poolId: string, state: SimPoolState) => void
  busyPoolId?: string | null
}

export function AppScreen({
  setup,
  pageId,
  session,
  load,
  groupsLoad,
  actions,
  onOpenProvider,
  onRetryGroups,
  onRetryAccount,
  onDisconnect,
  onSetPoolState,
  busyPoolId,
}: AppScreenProps) {
  const targetNetwork = setup.network
  const isDevnet = Boolean(setup.isDevnet)
  const wrongNetwork = session != null && session.network !== targetNetwork
  const ready = load.state === 'ready' ? load.data : null
  const publicGroups = groupsLoad.state === 'ready' ? groupsLoad.groups : null
  const groupsError = groupsLoad.state === 'error' ? groupsLoad.message : null

  if (!setup.deployed) return <NotDeployed network={targetNetwork} />
  if (!setup.hasProvider) return <MissingProvider network={targetNetwork} onConfigure={onOpenProvider} />
  if (pageId === 'pools' && !wrongNetwork) {
    if (ready) {
      const { account, delegation, groups } = ready
      return account
        ? <PoolsPage groups={groups.map((g) => (g.id === account.group.id ? account.group : g))}
            currentId={account.status === 'closed' ? undefined : account.pool.id} myGroupId={account.status === 'closed' ? undefined : account.group.id}
            isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} producingTickers={setup.producingTickers} onSetPoolState={onSetPoolState} busyPoolId={busyPoolId} />
        : <PoolsPage groups={groups} currentId={delegation.pool?.id} walletPool isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} producingTickers={setup.producingTickers} onSetPoolState={onSetPoolState} busyPoolId={busyPoolId} />
    }
    if (groupsError) {
      return <LoadError title="Vigil could not load the pools" message={groupsError} onRetry={onRetryGroups} />
    }
    return <PoolsPage groups={publicGroups} isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} producingTickers={setup.producingTickers} onSetPoolState={onSetPoolState} busyPoolId={busyPoolId} />
  }
  if (session === undefined) return <Loading />
  if (session === null) {
    return <ConnectPanel page={pageId} groups={publicGroups} groupsError={groupsError} onRetryGroups={onRetryGroups} actions={actions} />
  }
  if (wrongNetwork) return <WrongNetwork session={session} expectedNetwork={targetNetwork} onDisconnect={onDisconnect} />
  if (load.state === 'loading') return <Loading />
  if (load.state === 'error') return <LoadError message={load.message} onRetry={onRetryAccount} />

  const { account, delegation, groups, activity } = load.data
  if (!account) {
    return pageId === 'overview'
      ? <NoAccount session={session} delegation={delegation} groups={groups} actions={actions} epochLengthSec={setup.epochLengthSec} />
      : <NeedAccount page={pageId} />
  }
  if (account.status === 'closed' && (pageId === 'overview' || pageId === 'account')) {
    return <Closed session={session} account={account} actions={actions} isDevnet={isDevnet} />
  }
  if (pageId === 'overview') {
    return (
      <OverviewPage
        session={session}
        account={account}
        activity={activity}
        actions={actions}
        isDevnet={isDevnet}
        producingTickers={setup.producingTickers}
        onSetPoolState={onSetPoolState}
        busyPoolId={busyPoolId}
      />
    )
  }
  if (pageId === 'rewards') return <RewardsPage account={account} activity={activity} actions={actions} isDevnet={isDevnet} producingTickers={setup.producingTickers} />
  if (pageId === 'activity') return <ActivityPage account={account} activity={activity} network={targetNetwork} isDevnet={isDevnet} />
  return <AccountPage session={session} account={account} actions={actions} isDevnet={isDevnet} />
}

export default function AppShell() {
  const path = usePath()
  const [session, setSession] = useState<WalletSession | null | undefined>(undefined)
  const [load, setLoad] = useState<LoadState>({ state: 'loading' })
  const [groupsLoad, setGroupsLoad] = useState<GroupsLoadState>({ state: 'loading' })
  const [connecting, setConnecting] = useState(false)
  const [providerOpen, setProviderOpen] = useState(false)
  const [providerRev, setProviderRev] = useState(0)
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const [pending, setPending] = useState<PendingTx | null>(null)
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set())
  const [timedOut, setTimedOut] = useState<ReadonlySet<string>>(new Set())
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [setup, setSetup] = useState<SetupStatus>(() => api.getSetupStatus())
  const [epochTiming, setEpochTiming] = useState<EpochTiming | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [busyPoolId, setBusyPoolId] = useState<string | null>(null)
  const [toppingUp, setToppingUp] = useState(false)
  const [menu, setMenu] = useState(false)
  const dialogOpen = useRef(false)
  const confirmedRef = useRef<Set<string>>(new Set())
  const counter = useRef(0)

  useEffect(() => {
    dialogOpen.current = dialog !== null
  }, [dialog])

  const toast = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = ++counter.current
    setToasts((all) => [...all, { ...t, id }])
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 7000)
  }, [])

  const loadGroups = useCallback(async (force = false) => {
    if (force) api.invalidateCache?.()
    setGroupsLoad({ state: 'loading' })
    try {
      const groups = await api.getGroups()
      setGroupsLoad({ state: 'ready', groups })
    } catch (e) {
      setGroupsLoad({ state: 'error', message: safeErrorMessage(e) })
    }
  }, [])

  const refresh = useCallback(async (s: WalletSession, quiet = false, force = false) => {
    if (force) api.invalidateCache?.()
    if (!quiet) setLoad({ state: 'loading' })
    try {
      const [delegation, groups, account, activity] = await Promise.all([
        api.getDelegation(s),
        api.getGroups().catch((e) => {
          setGroupsLoad({ state: 'error', message: safeErrorMessage(e) })
          throw e
        }),
        api.getAccount(s), api.getActivity(s),
      ])
      setGroupsLoad({ state: 'ready', groups })
      setLoad({ state: 'ready', data: { delegation, groups, account, activity } })
      if (delegation.epochTiming) setEpochTiming(delegation.epochTiming)
    } catch (e) {
      setLoad({ state: 'error', message: safeErrorMessage(e) })
    }
  }, [])

  const targetNetwork = setup.network
  const isDevnet = Boolean(setup.isDevnet)
  const liveBlocked = !setup.deployed || !setup.hasProvider

  const track = useCallback((tx: PendingTx) => {
    if (confirmedRef.current.has(tx.txHash)) return
    setTimedOut((all) => {
      if (!all.has(tx.txHash)) return all
      const next = new Set(all)
      next.delete(tx.txHash)
      return next
    })
    setPending(tx)
    const refreshAfterConfirm = async () => {
      const s = await api.getSession()
      if (s) {
        setSession(s)
        await refresh(s, true)
      }
    }
    const markDone = () => {
      confirmedRef.current.add(tx.txHash)
      setConfirmed((all) => new Set(all).add(tx.txHash))
      setPending((p) => (p?.txHash === tx.txHash ? null : p))
      setToasts((all) => all.filter((t) => t.tone !== 'info'))
      if (!dialogOpen.current) toast({ text: DONE_TEXT[tx.kind], href: isDevnet ? undefined : explorerTxUrl(tx.txHash, targetNetwork) })
    }
    void finalizeConfirmedTx({
      confirm: () => api.awaitConfirmation(tx.txHash),
      refreshAfterConfirm,
      markDone,
    }).catch(async (e) => {
      // With the dialog closed, perform the same final lookup the dialog does on rebuild
      // before re-enabling page buttons, so both ways of waiting end alike.
      if (!dialogOpen.current && api.isTxConfirmed) {
        const landed = await api.isTxConfirmed(tx.txHash).catch(() => false)
        if (landed) {
          await finalizeConfirmedTx({
            confirm: async () => {},
            refreshAfterConfirm,
            markDone,
          })
          return
        }
      }
      setTimedOut((all) => new Set(all).add(tx.txHash))
      setPending((p) => (p?.txHash === tx.txHash ? null : p))
      setToasts((all) => all.filter((t) => t.tone !== 'info'))
      if (!dialogOpen.current) {
        toast({
          tone: 'info',
          text: tx.uncertain
            ? `${PENDING_TEXT[tx.kind]} was not seen on chain, but it may still arrive.`
            : safeErrorMessage(e),
          href: isDevnet ? undefined : explorerTxUrl(tx.txHash, targetNetwork),
        })
      }
    })
  }, [refresh, toast, targetNetwork, isDevnet])

  // Restore the wallet session and load public pool groups independently so Pools never waits for the account.
  useEffect(() => {
    let live = true
    void (async () => {
      const st = api.ensureReady ? await api.ensureReady() : api.getSetupStatus()
      if (!live) return
      setSetup(st)
      if (!st.deployed || !st.hasProvider) {
        setSession(null)
        return
      }
      if (st.isDevnet && api.getEpochTiming) {
        void api.getEpochTiming().then((et) => { if (live && et) setEpochTiming(et) }).catch(() => {})
      }
      const groupsPromise = loadGroups()
      const [s, p] = await Promise.all([api.getSession(), api.getPendingTx()])
      if (!live) return
      setSession(s)
      if (p && !confirmedRef.current.has(p.txHash)) track(p)
      if (s && s.network === st.network) void refresh(s)
      await groupsPromise
    })()
    return () => { live = false }
  }, [loadGroups, refresh, track, providerRev])

  // On a local devnet, keep the epoch countdown ticking and quietly refresh state so
  // automated operator moves and arriving rewards appear without manual reloads.
  useEffect(() => {
    if (!isDevnet) return
    const tick = setInterval(() => setNowMs(Date.now()), 1_000)
    const syncClock = setInterval(() => {
      void api.getEpochTiming?.().then((et) => { if (et) setEpochTiming(et) }).catch(() => {})
    }, 5_000)
    return () => {
      clearInterval(tick)
      clearInterval(syncClock)
    }
  }, [isDevnet])

  useEffect(() => {
    if (!isDevnet || !session || session.network !== targetNetwork) return
    const poll = setInterval(() => {
      if (dialogOpen.current || pending !== null) return
      void (async () => {
        const s = await api.getSession().catch(() => null)
        if (s && !dialogOpen.current) {
          setSession(s)
          await refresh(s, true, true)
        }
      })()
    }, 8_000)
    return () => clearInterval(poll)
  }, [isDevnet, session, targetNetwork, pending, refresh])

  const handleSetPoolState = useCallback(async (poolId: string, state: SimPoolState) => {
    if (!api.setDevnetPoolState) return
    setBusyPoolId(poolId)
    try {
      await api.setDevnetPoolState(poolId, state)
      if (session && session.network === targetNetwork) {
        await refresh(session, true, true)
      } else {
        await loadGroups(true)
      }
      toast({ text: `Pool set to ${state}.` })
    } catch (e) {
      toast({ tone: 'info', text: safeErrorMessage(e) })
    } finally {
      setBusyPoolId(null)
    }
  }, [session, targetNetwork, refresh, loadGroups, toast])

  const handleTopUp = useCallback(async () => {
    if (!api.topUpDevnetWallet || toppingUp) return
    setToppingUp(true)
    setMenu(false)
    try {
      await api.topUpDevnetWallet(10_000)
      const s = await api.getSession()
      if (s) {
        setSession(s)
        await refresh(s, true, true)
      }
      toast({ text: 'Added 10,000 test ADA to your devnet wallet.' })
    } catch (e) {
      toast({ tone: 'info', text: safeErrorMessage(e) })
    } finally {
      setToppingUp(false)
    }
  }, [toppingUp, refresh, toast])

  const ready = load.state === 'ready' ? load.data : null

  const openTx = useCallback((kind: TxKind, group?: PoolGroup) => {
    if (!canOpenTxDialog(kind, session, ready) || !session || !ready) return
    const g = group ? ready.groups.find((candidate) => candidate.id === group.id) : ready.groups[0]
    const pool = kind === 'open' && g ? startPool(g, ready.delegation.pool) : undefined
    if (kind === 'open' && !pool) return
    setDialog({
      kind, key: ++counter.current,
      ctx: {
        session, account: ready.account,
        group: kind === 'open' ? g : undefined,
        startPool: pool,
        walletPool: ready.delegation.pool,
      },
    })
  }, [session, ready])

  const disconnect = async () => {
    await api.disconnect()
    setMenu(false)
    setSession(null)
    setLoad({ state: 'loading' })
    void loadGroups()
  }

  const actions: Actions = {
    tx: (kind) => openTx(kind),
    open: (group) => openTx('open', group),
    connect: () => setConnecting(true),
    busy: pending !== null,
  }

  const closeDialog = () => {
    if (dialog && pending) {
      toast({
        tone: 'info',
        text: pending.uncertain
          ? `${PENDING_TEXT[pending.kind]} may have been sent. Checking the network.`
          : `${PENDING_TEXT[pending.kind]} submitted. Waiting for the network.`,
        href: isDevnet ? undefined : explorerTxUrl(pending.txHash, targetNetwork),
      })
    }
    setDialog(null)
  }

  const pageId: PageId = NAV.find((n) => n.to === path)?.id ?? 'overview'
  const title = NAV.find((n) => n.id === pageId)!.label
  const wrongNetwork = session != null && session.network !== targetNetwork

  let devnetBadgeText = 'Devnet'
  if (isDevnet) {
    const timing = epochTiming ?? ready?.delegation.epochTiming ?? null
    const ep = timing?.epoch ?? ready?.delegation.currentEpoch
    if (ep !== undefined) {
      if (timing && timing.epochLengthSec > 0) {
        const elapsedSec = Math.max(0, Math.floor((nowMs - timing.observedAtMs) / 1000))
        const leftSec = Math.max(0, timing.epochLengthSec - ((timing.epochSlot + elapsedSec) % timing.epochLengthSec))
        devnetBadgeText = `Devnet · epoch ${ep} · ${leftSec}s left`
      } else {
        devnetBadgeText = `Devnet · epoch ${ep}`
      }
    }
  }

  const providerControl = !isDevnet ? (
    <div className="proto">
      <button type="button" className="proto-btn" onClick={() => setProviderOpen(true)}>
        Provider: {setup.providerLabel ?? 'Configure'}
      </button>
    </div>
  ) : null

  return (
    <div className="shell">
      <aside className="side">
        <Link className="brand" to="/app" aria-label="Vigil, overview"><Logo /><span>Vigil</span></Link>
        <nav className="sidenav" aria-label="Sections">
          {NAV.map((n) => (
            <Link key={n.id} to={n.to} className={`navitem${n.id === pageId ? ' is-active' : ''}`} aria-current={n.id === pageId ? 'page' : undefined} title={n.label}>
              <n.icon /><span>{n.label}</span>
            </Link>
          ))}
        </nav>
        <div className="side-foot">
          <Link className="navitem navitem-quiet" to="/" title="About Vigil"><IconInfo /><span>About Vigil</span></Link>
          {providerControl}
        </div>
      </aside>

      <div className="main">
        {wrongNetwork && (
          <div className="banner" role="alert">
            Your wallet is on {session.network}. This Vigil deployment runs on {targetNetwork} only. Switch network in your wallet.
          </div>
        )}
        <header className="mainbar">
          <Link className="brand mainbar-brand" to="/app" aria-label="Vigil, overview"><Logo /></Link>
          <h1 className="mainbar-title">{title}</h1>
          <div className="mainbar-right">
            <span className={`netbadge${wrongNetwork ? ' is-wrong' : ''}`}>
              <span className="chip-dot" />
              {isDevnet && !wrongNetwork
                ? devnetBadgeText
                : (session ? networkName(session.network) : networkName(targetNetwork))}
            </span>
            {!isDevnet && (
              <span className="mainbar-provider">
                <Button size="sm" variant="ghost" onClick={() => setProviderOpen(true)}>
                  {setup.providerLabel ?? 'Provider'}
                </Button>
              </span>
            )}
            {!isDevnet && session && ready && !wrongNetwork && <span className="epoch">Epoch {ready.delegation.currentEpoch}</span>}
            {session ? (
              <div className="walletwrap">
                <button type="button" className="walletbtn" aria-expanded={menu} aria-haspopup="menu" onClick={() => setMenu((m) => !m)}>
                  <span className="walletbtn-bal"><Ada lovelace={session.lovelace} /></span>
                  <span className="walletbtn-addr"><span className="mono">{truncateMiddle(session.address, 9, 4)}</span><IconChevron size={14} /></span>
                </button>
                {menu && (
                  <div className="menu" role="menu">
                    <div className="menu-head">
                      <span>{session.walletName}</span>
                      <span className="mono">{truncateMiddle(session.address, 14, 8)}</span>
                      <span className="menu-bal"><Ada lovelace={session.lovelace} /> in this wallet</span>
                    </div>
                    {isDevnet && session.walletId === 'vigil-devnet' && (
                      <button type="button" role="menuitem" disabled={toppingUp} onClick={() => void handleTopUp()}>
                        {toppingUp ? 'Topping up…' : 'Top up 10,000 test ADA'}
                      </button>
                    )}
                    <button type="button" role="menuitem" onClick={() => { void navigator.clipboard?.writeText(session.address); setMenu(false) }}>Copy address</button>
                    {!isDevnet && (
                      <a role="menuitem" href={explorerAddressUrl(session.address, targetNetwork)} target="_blank" rel="noreferrer">View on explorer</a>
                    )}
                    <button type="button" role="menuitem" onClick={() => void disconnect()}>Disconnect</button>
                  </div>
                )}
              </div>
            ) : (
              !liveBlocked && session === null && <Button variant={pageId === 'pools' ? 'primary' : 'secondary'} onClick={() => setConnecting(true)}>Connect wallet</Button>
            )}
          </div>
        </header>

        <main className="page">
          {pending && !dialog && (
            <Notice tone={pending.uncertain ? 'warn' : 'info'}
              title={pending.uncertain ? `${PENDING_TEXT[pending.kind]} may have been sent` : `${PENDING_TEXT[pending.kind]} submitted`}
              action={
                <span className="pendingside">
                  <Spinner size={14} />
                  {isDevnet
                    ? <span className="mono">{shortHash(pending.txHash)}</span>
                    : <ExtLink href={explorerTxUrl(pending.txHash, targetNetwork)}>View transaction</ExtLink>}
                </span>
              }>
              {pending.lovelace !== undefined ? `${formatAda(pending.lovelace)} ADA. ` : ''}
              {pending.uncertain
                ? 'Checking the network for this transaction. The figures update if it confirms.'
                : 'Waiting for the network to confirm. The figures update when it does.'}
            </Notice>
          )}
          <AppScreen
            setup={setup}
            pageId={pageId}
            session={session}
            load={load}
            groupsLoad={groupsLoad}
            actions={actions}
            onOpenProvider={() => setProviderOpen(true)}
            onRetryGroups={() => void loadGroups(true)}
            onRetryAccount={() => { if (session) void refresh(session, false, true) }}
            onDisconnect={() => void disconnect()}
            onSetPoolState={isDevnet && setup.devnetServiceAvailable ? (id, st) => void handleSetPoolState(id, st) : undefined}
            busyPoolId={busyPoolId}
          />
        </main>

        <footer className="appfoot">
          <span>
            {isDevnet
              ? 'Vigil on Cardano devnet. Test ADA only.'
              : `Vigil on Cardano ${targetNetwork}.${targetNetwork !== 'mainnet' ? ' Test ADA only.' : ''}`}
          </span>
          <Link className="appfoot-about" to="/">About Vigil</Link>
          {providerControl}
        </footer>
      </div>

      <nav className="tabbar" aria-label="Sections">
        {NAV.map((n) => (
          <Link key={n.id} to={n.to} className={`tab-item${n.id === pageId ? ' is-active' : ''}`} aria-current={n.id === pageId ? 'page' : undefined}>
            <n.icon /><span>{n.label}</span>
          </Link>
        ))}
      </nav>

      {connecting && session == null && (
        <ConnectDialog network={targetNetwork} isDevnet={isDevnet} onClose={() => setConnecting(false)}
          onConnected={(s) => {
            setConnecting(false)
            setSession(s)
            if (s.network === targetNetwork) void refresh(s)
          }} />
      )}
      {providerOpen && (
        <ProviderDialog
          network={targetNetwork}
          onClose={() => setProviderOpen(false)}
          onSaved={() => {
            api.invalidateCache?.()
            setProviderOpen(false)
            setProviderRev((n) => n + 1)
          }}
        />
      )}
      {dialog && (
        <TxDialog
          key={dialog.key}
          kind={dialog.kind}
          ctx={dialog.ctx}
          liveAccount={ready?.account ?? null}
          isDevnet={isDevnet}
          epochLengthSec={setup.epochLengthSec}
          confirmed={confirmed}
          timedOut={timedOut}
          onSubmitted={track}
          onRefreshAccount={session ? () => refresh(session, true, true) : undefined}
          onClose={closeDialog}
          onNext={(kind) => { setDialog(null); setTimeout(() => openTx(kind), 0) }}
        />
      )}
      <Toasts items={toasts} onDismiss={(id) => setToasts((all) => all.filter((t) => t.id !== id))} />
    </div>
  )
}

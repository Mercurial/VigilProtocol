import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import { api } from './api'
import { safeErrorMessage } from './api/provider'
import type {
  Account, ActivityItem, Delegation, EpochTiming, Network, PendingTx, PoolGroup, SetupStatus, SimPoolState, TxKind, WalletSession,
} from './api/types'
import { DevnetPanel } from './DevnetPanel'
import { ConnectDialog, ProviderDialog, TxDialog } from './dialogs'
import type { TxCtx } from './dialogs'
import { canOpenTxDialog, finalizeConfirmedTx } from './txDialogState'
import { epochAt, epochClockFromTiming, explorerAddressUrl, explorerTxUrl, formatAda, formatAdaBar, networkEpochClock, networkName, shortHash, steadyEpochClock, targetNetworkName, truncateMiddle, type EpochClock } from './lib/format'
import { EpochBar } from './EpochBar'
import { Link, usePath } from './router'
import {
  AccountPage, ActivityPage, Closed, ConnectPanel, LoadError, Loading, MissingProvider, NeedAccount,
  NoAccount, NotDeployed, OverviewPage, PoolsPage, RewardsPage, WrongNetwork, startPool,
} from './screens'
import type { Actions } from './screens'
import {
  Button, ExtLink, IconAccount, IconActivity, IconChevron, IconInfo, IconOverview, IconPools,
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
  reclaim: 'ADA withdrawal',
  close: 'Closing your account',
}
const DONE_TEXT: Record<TxKind, string> = {
  open: 'Account opened.',
  deposit: 'Deposit confirmed.',
  withdraw: 'Rewards withdrawn.',
  reclaim: 'ADA withdrawn.',
  close: 'Account closed.',
}

const COMPACT_SHELL = '(max-width: 1080px)'
function subscribeCompactShell(onChange: () => void) {
  const query = window.matchMedia(COMPACT_SHELL)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const compactShell = () => window.matchMedia(COMPACT_SHELL).matches
const wideShell = () => false

const TOPBAR_HINT_KEY = 'vigil.topbar.v1'
interface WalletHint { address: string; hasAccount: boolean; stakedText: string; width: number }
function readWalletHint(): WalletHint | null {
  try {
    const h = JSON.parse(localStorage.getItem(TOPBAR_HINT_KEY) ?? 'null')
    return typeof h?.address === 'string' && typeof h.hasAccount === 'boolean' && typeof h.stakedText === 'string' &&
      Number.isFinite(h.width) && h.width > 0 && h.width < 600 ? h : null
  } catch { return null }
}
function writeWalletHint(hint: WalletHint | null) {
  try {
    if (!hint) localStorage.removeItem(TOPBAR_HINT_KEY)
    else localStorage.setItem(TOPBAR_HINT_KEY, JSON.stringify(hint))
  } catch { /* Optional; the default skeleton still works. */ }
}

function WalletFigure({ kind, lovelace, labelled }: { kind: 'Staked' | 'In account' | 'Wallet'; lovelace: bigint; labelled: boolean }) {
  return (
    <span className={kind === 'Wallet' ? 'walletbtn-bal' : 'walletbtn-staked'} title={`${formatAda(lovelace)} ADA`}>
      <span className={`walletbtn-label${labelled ? '' : ' walletbtn-label-phone'}`}>{kind}</span>
      <span className="walletbtn-amount">{formatAdaBar(lovelace)} ADA</span>
    </span>
  )
}

function WalletBalances({ session, accountLovelace, accountLabel }: { session: WalletSession; accountLovelace: bigint | null; accountLabel: 'Staked' | 'In account' }) {
  return (
    <dl className="menu-bal">
      {accountLovelace !== null && <div><dt>{accountLabel === 'Staked' ? 'Staked in Vigil' : accountLabel}</dt><dd>{formatAda(accountLovelace)} ADA</dd></div>}
      <div><dt>In wallet</dt><dd>{formatAda(session.lovelace)} ADA</dd></div>
    </dl>
  )
}

function NetworkBadge({ network, isDevnet, wrongNetwork }: { network: Network; isDevnet: boolean; wrongNetwork: boolean }) {
  if (!isDevnet && network !== 'preprod') return null
  return <span className={`netbadge${wrongNetwork ? ' is-wrong' : ''}`}>{isDevnet ? 'Devnet' : 'Preprod'}</span>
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
            isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} />
        : <PoolsPage groups={groups} currentId={delegation.pool?.id} walletPool isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} />
    }
    if (groupsError) {
      return <LoadError title="Vigil could not load the pools" message={groupsError} onRetry={onRetryGroups} />
    }
    return <PoolsPage groups={publicGroups} isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} />
  }
  if (session === undefined) return <Loading />
  if (session === null) {
    return <ConnectPanel page={pageId} groups={publicGroups} groupsError={groupsError} onRetryGroups={onRetryGroups} actions={actions} />
  }
  if (wrongNetwork) return <WrongNetwork session={session} expectedNetwork={targetNetwork} isDevnet={isDevnet} onDisconnect={onDisconnect} />
  if (load.state === 'loading') return <Loading />
  if (load.state === 'error') return <LoadError message={load.message} onRetry={onRetryAccount} />

  const { account, delegation, groups, activity } = load.data
  if (!account) {
    return pageId === 'overview'
      ? <NoAccount session={session} delegation={delegation} groups={groups} actions={actions} epochLengthSec={setup.epochLengthSec} isDevnet={isDevnet} feeBps={setup.feeBps} />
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
  const [devnetTime, setDevnetTime] = useState<{ clock: EpochClock | null; epoch?: number }>()
  const [menu, setMenu] = useState(false)
  const compact = useSyncExternalStore(subscribeCompactShell, compactShell, wideShell)
  const walletWrapRef = useRef<HTMLDivElement>(null)
  const walletButtonRef = useRef<HTMLButtonElement>(null)
  const walletMenuRef = useRef<HTMLDivElement>(null)
  const walletMenuId = useId()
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

  const syncDevnetClock = useCallback((timing: EpochTiming | null) => {
    const next = timing && epochClockFromTiming(timing)
    setDevnetTime((prev) => {
      const clock = next ? steadyEpochClock(prev?.clock, next) : prev?.clock ?? null
      const epoch = timing?.epoch ?? prev?.epoch
      return prev?.clock === clock && prev.epoch === epoch ? prev : { clock, epoch }
    })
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
      if (delegation.epochTiming) syncDevnetClock(delegation.epochTiming)
    } catch (e) {
      setLoad({ state: 'error', message: safeErrorMessage(e) })
    }
  }, [syncDevnetClock])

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
            ? `${tx.kind === 'reclaim' ? 'Move to your wallet' : PENDING_TEXT[tx.kind]} was not seen on chain, but it may still arrive.`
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
        void api.getEpochTiming().catch(() => null).then((et) => { if (live) syncDevnetClock(et) })
      } else if (st.isDevnet) {
        syncDevnetClock(null)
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
  }, [loadGroups, refresh, track, providerRev, syncDevnetClock])

  // Reconcile the local clock with the node; EpochBar owns the visual ticks.
  useEffect(() => {
    if (!isDevnet) return
    let live = true
    const syncClock = setInterval(() => {
      void api.getEpochTiming?.().catch(() => null).then((et) => { if (live) syncDevnetClock(et) })
    }, 5_000)
    return () => { live = false; clearInterval(syncClock) }
  }, [isDevnet, syncDevnetClock])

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
    if (!api.setDevnetPoolState) throw new Error('Pool state service unavailable')
    await api.setDevnetPoolState(poolId, state)
    if (session && session.network === targetNetwork) {
      await refresh(session, true, true)
    } else {
      await loadGroups(true)
    }
  }, [session, targetNetwork, refresh, loadGroups])

  const handleTopUp = useCallback(async () => {
    if (!api.topUpDevnetWallet) throw new Error('Wallet top-up unavailable')
    await api.topUpDevnetWallet(10_000)
    const s = await api.getSession()
    if (s) {
      setSession(s)
      await refresh(s, true, true)
    }
  }, [refresh])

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
        feeBps: setup.feeBps,
      },
    })
  }, [session, ready, setup.feeBps])

  const disconnect = async () => {
    await api.disconnect()
    writeWalletHint(null)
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
          ? `${PENDING_TEXT[pending.kind]} may have been sent.`
          : `${PENDING_TEXT[pending.kind]} submitted.`,
        href: isDevnet ? undefined : explorerTxUrl(pending.txHash, targetNetwork),
      })
    }
    setDialog(null)
  }

  const pageId: PageId = NAV.find((n) => n.to === path)?.id ?? 'overview'
  const title = NAV.find((n) => n.id === pageId)!.label
  const wrongNetwork = session != null && session.network !== targetNetwork

  const networkBadge = <NetworkBadge network={targetNetwork} isDevnet={isDevnet} wrongNetwork={wrongNetwork} />
  const currentEpoch = wrongNetwork ? undefined : ready?.delegation.currentEpoch
  const checkedAt = ready?.delegation.checkedAt
  const publicClock = useMemo(() => {
    if (isDevnet || currentEpoch === undefined || checkedAt === undefined) return null
    const clock = networkEpochClock(targetNetwork)
    return Math.abs(epochAt(clock, Date.parse(checkedAt)).epoch - currentEpoch) <= 1 ? clock : null
  }, [isDevnet, currentEpoch, checkedAt, targetNetwork])
  const epochClock = isDevnet ? (liveBlocked ? null : devnetTime?.clock)
    : session === undefined || (session && !wrongNetwork && load.state === 'loading') ? undefined : publicClock
  const headerAccount = wrongNetwork ? null : ready?.account
  const accountLabel = headerAccount?.status === 'open' && headerAccount.pool.id ? 'Staked' : 'In account'
  const accountLovelace = headerAccount && (headerAccount.status === 'open' || headerAccount.lovelace > 0n)
    ? headerAccount.lovelace : null
  const address = session?.address
  const stakedText = accountLovelace !== null ? formatAdaBar(accountLovelace) : ''
  const walletLoading = session === undefined || (session !== null && !wrongNetwork && load.state === 'loading')
  const rememberedWallet = walletLoading ? readWalletHint() : null
  const walletHint = address && rememberedWallet?.address !== address ? null : rememberedWallet

  useEffect(() => {
    const button = walletButtonRef.current
    if (!button || !address || wrongNetwork || load.state !== 'ready') return
    const save = () => {
      const width = Math.ceil(button.getBoundingClientRect().width)
      if (width > 0) writeWalletHint({ address, hasAccount: accountLovelace !== null, stakedText, width })
    }
    save()
    const observer = new ResizeObserver(save)
    observer.observe(button)
    return () => observer.disconnect()
  }, [address, accountLovelace, wrongNetwork, load.state, stakedText])

  const closeWalletMenu = useCallback(() => {
    setMenu(false)
    walletButtonRef.current?.focus()
  }, [])
  const menuItems = () => Array.from(walletMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])
  const menuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = menuItems()
    const current = items.indexOf(document.activeElement as HTMLElement)
    switch (event.key) {
      case 'Escape': event.preventDefault(); closeWalletMenu(); return
      case 'Tab': setTimeout(() => setMenu(false), 0); return
      case 'Home': event.preventDefault(); items[0]?.focus(); return
      case 'End': event.preventDefault(); items.at(-1)?.focus(); return
      case 'ArrowDown': event.preventDefault(); items[(current + 1) % items.length]?.focus(); return
      case 'ArrowUp': event.preventDefault(); items[(current + items.length - 1) % items.length]?.focus(); return
    }
  }
  useEffect(() => {
    if (!menu) return
    walletMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !walletWrapRef.current?.contains(event.target)) setMenu(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('focusin', dismissOutside)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('focusin', dismissOutside)
    }
  }, [menu])

  const providerLabel = setup.providerLabel ? `Provider: ${setup.providerLabel}` : 'Choose provider'
  const providerControl = !isDevnet ? (
    <div className="proto">
      <button type="button" className="proto-btn" onClick={() => setProviderOpen(true)}>{providerLabel}</button>
    </div>
  ) : null

  return (
    <div className="shell">
      <aside className="side">
        <div className="side-brand">
          <Link className="brand" to="/app" aria-label="Vigil, overview"><Logo /><span>Vigil</span></Link>
          {!compact && networkBadge}
        </div>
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
            Wallet is on {networkName(session.network)}. Switch it to {targetNetworkName(targetNetwork, isDevnet)}.
          </div>
        )}
        <header className="mainbar">
          <Link className="brand mainbar-brand" to="/app" aria-label="Vigil, overview"><Logo /></Link>
          {compact && networkBadge}
          <h1 className="mainbar-title">{title}</h1>
          <div className="mainbar-right">
            <EpochBar clock={epochClock} epoch={isDevnet ? devnetTime?.epoch ?? currentEpoch : currentEpoch} />
            {!isDevnet && (
              <span className="mainbar-provider">
                <Button size="sm" variant="ghost" onClick={() => setProviderOpen(true)}>{providerLabel}</Button>
              </span>
            )}
            {walletLoading ? (
              <span className={`walletbtn walletbtn-skeleton${walletHint?.hasAccount ? ' has-account' : ''}`} aria-hidden="true"
                style={walletHint ? { width: walletHint.width } : undefined}><span /><span /></span>
            ) : session ? (
              <div className="walletwrap" ref={walletWrapRef}>
                <button type="button" className={`walletbtn${accountLovelace !== null ? ' has-account' : ''}`} ref={walletButtonRef}
                  title={accountLovelace !== null ? `Wallet: ${formatAda(session.lovelace)} ADA` : undefined}
                  aria-expanded={menu} aria-haspopup="menu" aria-controls={menu ? walletMenuId : undefined}
                  onClick={() => setMenu((m) => !m)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') { event.preventDefault(); if (menu) menuItems()[0]?.focus(); else setMenu(true) }
                    if (event.key === 'Escape' && menu) { event.preventDefault(); closeWalletMenu() }
                  }}>
                  {accountLovelace !== null && <WalletFigure kind={accountLabel} lovelace={accountLovelace} labelled />}
                  <WalletFigure kind="Wallet" lovelace={session.lovelace} labelled={accountLovelace !== null} />
                  <span className="walletbtn-addr"><span className="mono">{truncateMiddle(session.address, 9, 4)}</span><IconChevron size={14} /></span>
                </button>
                {menu && (
                  <div className="menu" id={walletMenuId} ref={walletMenuRef} role="menu" aria-label="Wallet" onKeyDown={menuKey}>
                    <div className="menu-head">
                      <span>{session.walletId === 'vigil-devnet' ? 'Devnet wallet' : session.walletName}</span>
                      <span className="mono" title={session.address}>{truncateMiddle(session.address, 14, 8)}</span>
                      <WalletBalances session={session} accountLovelace={accountLovelace} accountLabel={accountLabel} />
                    </div>
                    <button type="button" role="menuitem" tabIndex={-1} onClick={() => {
                      closeWalletMenu()
                      void navigator.clipboard?.writeText(session.address).then(
                        () => toast({ text: 'Address copied.' }),
                        () => toast({ tone: 'info', text: 'Could not copy address.' }),
                      )
                    }}>Copy address</button>
                    {!isDevnet && (
                      <a role="menuitem" tabIndex={-1} href={explorerAddressUrl(session.address, targetNetwork)} target="_blank" rel="noreferrer" onClick={closeWalletMenu}>View on explorer</a>
                    )}
                    <button type="button" role="menuitem" tabIndex={-1} onClick={() => void disconnect()}>Disconnect</button>
                  </div>
                )}
              </div>
            ) : (
              !liveBlocked && <Button variant={pageId === 'pools' ? 'primary' : 'secondary'} onClick={() => setConnecting(true)}>Connect wallet</Button>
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
              {pending.lovelace !== undefined
                ? `${pending.kind === 'reclaim' ? 'Net to your wallet: ' : ''}${formatAda(pending.lovelace)} ADA. `
                : ''}
              {pending.uncertain
                ? 'Checking for confirmation.'
                : 'Waiting for confirmation.'}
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
          />
        </main>

        {compact && (
          <footer className="appfoot">
            <Link className="appfoot-about" to="/">About Vigil</Link>
            {providerControl}
          </footer>
        )}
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
      {isDevnet && (
        <DevnetPanel
          groups={groupsLoad.state === 'ready' ? groupsLoad.groups : []}
          currentPool={ready?.account?.pool}
          producingTickers={setup.producingTickers}
          onSetPoolState={setup.devnetServiceAvailable && api.setDevnetPoolState ? handleSetPoolState : undefined}
          onTopUp={session?.walletId === 'vigil-devnet' && api.topUpDevnetWallet ? handleTopUp : undefined}
          dialogOpen={Boolean(dialog || providerOpen || (connecting && session == null))}
        />
      )}
    </div>
  )
}

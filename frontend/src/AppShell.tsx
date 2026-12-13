import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import { api } from './api'
import { providerRecoveryMessage, safeErrorMessage } from './api/provider'
import type {
  Account, ActivityItem, Delegation, EpochTiming, Network, PendingTx, PoolGroup, SetupStatus, SimPoolState, TxKind, WalletSession,
} from './api/types'
import { DevnetPanel } from './DevnetPanel'
import { ConnectDialog, ProviderDialog, TxDialog } from './dialogs'
import type { TxCtx } from './dialogs'
import { canOpenTxDialog, CONFIRM_REFRESH_TIMEOUT_MS, finalizeConfirmedTx } from './txDialogState'
import { epochAt, epochClockFromTiming, explorerAddressUrl, explorerTxUrl, formatAda, formatAdaBar, networkEpochClock, networkName, shortHash, steadyEpochClock, targetNetworkName, truncateMiddle, type EpochClock } from './lib/format'
import { EpochBar } from './EpochBar'
import { defaultGroup, startPool } from './lib/poolChoices'
import { Link, usePath } from './router'
import {
  AccountPage, ActivityPage, Closed, ConnectPanel, LoadError, Loading, MissingProvider, NeedAccount,
  NoAccount, NotDeployed, OverviewPage, PoolsPage, RewardsPage, WrongNetwork,
} from './screens'
import type { Actions } from './screens'
import {
  Button, ExtLink, IconAccount, IconActivity, IconChevron, IconInfo, IconOverview, IconPools,
  IconRewards, Logo, Notice, Spinner, Toasts,
} from './ui'
import type { ToastItem } from './ui'

export interface AppData {
  groups: PoolGroup[]
  account: Account | null
  activity: ActivityItem[]
}
export type LoadState = { state: 'loading' } | { state: 'ready'; data: AppData } | { state: 'error'; message: string }
export type GroupsLoadState = { state: 'loading' } | { state: 'ready'; groups: PoolGroup[] } | { state: 'error'; message: string }
interface OpenDialog { kind: TxKind; ctx: TxCtx; key: number; context: number }
type DelegationLoad = { state: 'loading' } | { state: 'ready'; data: Delegation } | { state: 'error'; message: string }

function sameWallet(a: WalletSession | null | undefined, b: WalletSession | null | undefined): boolean {
  return a === b || (a != null && b != null && a.walletId === b.walletId && a.address === b.address && a.network === b.network)
}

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
  delegationLoad?: DelegationLoad
  actions: Actions
  providerOpen: boolean
  onOpenProvider: () => void
  onProviderSaved: () => void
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
  delegationLoad,
  actions,
  providerOpen,
  onOpenProvider,
  onProviderSaved,
  onRetryGroups,
  onRetryAccount,
  onDisconnect,
}: AppScreenProps) {
  const targetNetwork = setup.network
  const isDevnet = Boolean(setup.isDevnet)
  const wrongNetwork = session != null && session.network !== targetNetwork
  const ready = load.state === 'ready' ? load.data : null
  const delegation = delegationLoad?.state === 'ready' ? delegationLoad.data : undefined
  const delegationError = delegationLoad?.state === 'error' ? delegationLoad.message : undefined
  const publicGroups = groupsLoad.state === 'ready' ? groupsLoad.groups : null
  const groupsError = groupsLoad.state === 'error' ? groupsLoad.message : null

  if (!setup.deployed) return <NotDeployed network={targetNetwork} />
  if (!setup.hasProvider) {
    return <MissingProvider network={targetNetwork} providerOpen={providerOpen} onConfigure={onOpenProvider} onSaved={onProviderSaved} />
  }
  if (pageId === 'pools' && !wrongNetwork) {
    if (ready) {
      const { account, groups } = ready
      return account
        ? <PoolsPage groups={groups.map((g) => (g.id === account.group.id ? account.group : g))}
            currentId={account.status === 'closed' ? undefined : account.pool.id} myGroupId={account.status === 'closed' ? undefined : account.group.id}
            isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} />
        : <PoolsPage groups={groups} currentId={delegation?.pool?.id} walletPool isDevnet={isDevnet} cooldownEpochs={setup.cooldownEpochs} />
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

  const { account, groups, activity } = load.data
  if (!account) {
    return pageId === 'overview'
      ? <NoAccount session={session} delegation={delegation} delegationError={delegationError} groups={groups} actions={actions} epochLengthSec={setup.epochLengthSec} isDevnet={isDevnet} feeBps={setup.feeBps} />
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
  const [delegationLoad, setDelegationLoad] = useState<DelegationLoad>({ state: 'loading' })
  const [groupsLoad, setGroupsLoad] = useState<GroupsLoadState>({ state: 'loading' })
  const [connecting, setConnecting] = useState(false)
  const [providerOpen, setProviderOpen] = useState(false)
  const [sessionRequest, setSessionRequest] = useState({ restore: true })
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const [depositFollowup, setDepositFollowup] = useState<'loading' | { error: string }>()
  const [pending, setPending] = useState<PendingTx | null>(null)
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set())
  const [timedOut, setTimedOut] = useState<ReadonlySet<string>>(new Set())
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [setup, setSetup] = useState<SetupStatus>(() => api.getSetupStatus())
  const [devnetTime, setDevnetTime] = useState<{ clock: EpochClock | null; epoch?: number; indexerState?: EpochTiming['indexerState'] }>()
  const [menu, setMenu] = useState(false)
  const compact = useSyncExternalStore(subscribeCompactShell, compactShell, wideShell)
  const walletWrapRef = useRef<HTMLDivElement>(null)
  const walletButtonRef = useRef<HTMLButtonElement>(null)
  const walletMenuRef = useRef<HTMLDivElement>(null)
  const walletMenuId = useId()
  const dialogRef = useRef<OpenDialog | null>(null)
  const cancelDepositFollowup = useRef<(() => void) | null>(null)
  // Missing or wrong-group reads after a confirmed opening aren't evidence that there's no account.
  const openingGroup = useRef<string | undefined>(undefined)
  const sessionRef = useRef<WalletSession | null | undefined>(undefined)
  const mounted = useRef(false)
  const contextGeneration = useRef(0)
  const refreshGeneration = useRef(0)
  const refreshing = useRef(false)
  const groupsGeneration = useRef(0)
  const confirmedRef = useRef<Set<string>>(new Set())
  const counter = useRef(0)

  const showDialog = useCallback((next: OpenDialog | null) => {
    cancelDepositFollowup.current?.()
    setDepositFollowup(undefined)
    dialogRef.current = next
    setDialog(next)
  }, [])

  const resetWalletData = useCallback(() => {
    ++contextGeneration.current
    refreshing.current = false
    openingGroup.current = undefined
    showDialog(null)
    setPending(null)
    setLoad({ state: 'loading' })
    setDelegationLoad({ state: 'loading' })
  }, [showDialog])

  const updateSession = useCallback((next: WalletSession | null | undefined) => {
    if (next === undefined || !sameWallet(sessionRef.current, next)) resetWalletData()
    sessionRef.current = next
    setSession(next)
  }, [resetWalletData])

  const endMount = useCallback(() => {
    mounted.current = false
    refreshing.current = false
    ++contextGeneration.current
    ++groupsGeneration.current
    cancelDepositFollowup.current?.()
  }, [])

  useEffect(() => {
    mounted.current = true
    return endMount
  }, [endMount])

  const toast = useCallback((t: Omit<ToastItem, 'id'>) => {
    const id = ++counter.current
    setToasts((all) => [...all, { ...t, id }])
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 7000)
  }, [])

  const loadGroups = useCallback(async (force = false) => {
    const generation = ++groupsGeneration.current
    const current = () => mounted.current && groupsGeneration.current === generation
    if (force) api.invalidateCache?.()
    setGroupsLoad({ state: 'loading' })
    try {
      const groups = await api.getGroups()
      if (current()) setGroupsLoad({ state: 'ready', groups })
    } catch (e) {
      if (current()) setGroupsLoad({ state: 'error', message: safeErrorMessage(e) })
    }
  }, [])

  const syncDevnetClock = useCallback((timing: EpochTiming | null, source: 'health' | 'delegation' = 'health') => {
    const next = timing && epochClockFromTiming(timing)
    setDevnetTime((prev) => {
      // Delegation can seed the clock, but may finish after a newer health poll.
      if (source === 'delegation' && prev?.clock) return prev
      const clock = next ? steadyEpochClock(prev?.clock, next) : prev?.clock ?? null
      const epoch = timing?.epoch ?? prev?.epoch
      const indexerState = source === 'health' ? timing?.indexerState ?? prev?.indexerState : prev?.indexerState
      return prev?.clock === clock && prev.epoch === epoch && prev.indexerState === indexerState
        ? prev : { clock, epoch, indexerState }
    })
  }, [])

  const isDevnet = Boolean(setup.isDevnet)
  const refresh = useCallback(async (s: WalletSession, quiet = false, force = false) => {
    if (!mounted.current || !sameWallet(sessionRef.current, s)) return
    const context = contextGeneration.current
    const generation = ++refreshGeneration.current
    refreshing.current = true
    const current = () => mounted.current && contextGeneration.current === context && refreshGeneration.current === generation
    if (force) api.invalidateCache?.()
    if (!quiet) {
      setLoad({ state: 'loading' })
      setDelegationLoad({ state: 'loading' })
    }
    // Never wait on wallet delegation. On Yaci, avoid competing with the script's
    // local-state query: only the no-account views need the wallet stake key.
    const readDelegation = () => api.getDelegation(s).then((delegation) => {
      if (!current()) return
      setDelegationLoad({ state: 'ready', data: delegation })
      if (delegation.epochTiming) syncDevnetClock(delegation.epochTiming, 'delegation')
    }, (e) => {
      if (current()) setDelegationLoad({ state: 'error', message: safeErrorMessage(e) })
    })
    if (!isDevnet) void readDelegation()
    try {
      const [groups, account, activity] = await Promise.all([
        api.getGroups().catch((e) => {
          if (current()) setGroupsLoad({ state: 'error', message: safeErrorMessage(e) })
          throw e
        }),
        api.getAccount(s), api.getActivity(s),
      ])
      if (!current()) return
      setGroupsLoad({ state: 'ready', groups })
      if (openingGroup.current) {
        if (account?.status !== 'open' || account.group.id !== openingGroup.current) {
          setLoad({ state: 'error', message: 'Your new account is not visible yet.' })
          return
        }
        openingGroup.current = undefined
      }
      setLoad({ state: 'ready', data: { groups, account, activity } })
      if (isDevnet) {
        // Don't show a pre-open wallet result again when the user reclaims.
        if (account) setDelegationLoad({ state: 'loading' })
        else void readDelegation()
      }
    } catch (e) {
      if (current()) setLoad({ state: 'error', message: safeErrorMessage(e) })
    } finally {
      if (current()) refreshing.current = false
    }
  }, [isDevnet, syncDevnetClock])

  const targetNetwork = setup.network
  const liveBlocked = !setup.deployed || !setup.hasProvider

  const track = useCallback((tx: PendingTx) => {
    if (!mounted.current || confirmedRef.current.has(tx.txHash)) return
    const context = contextGeneration.current
    const current = () => mounted.current && contextGeneration.current === context
    const openGroup = tx.kind === 'open' && dialogRef.current?.kind === 'open' ? dialogRef.current.ctx.group?.id : undefined
    let finished = false
    setTimedOut((all) => {
      if (!all.has(tx.txHash)) return all
      const next = new Set(all)
      next.delete(tx.txHash)
      return next
    })
    setPending(tx)
    const refreshAfterConfirm = async () => {
      if (!current()) return
      if (openGroup) {
        openingGroup.current = openGroup
        setLoad({ state: 'loading' })
      }
      const s = await api.getSession({ restore: false })
      if (!current() || finished) return
      updateSession(s)
      if (s?.network === targetNetwork) await refresh(s, true)
    }
    const markDone = () => {
      finished = true
      if (!current()) return
      if (openingGroup.current) {
        setLoad((prev) => prev.state === 'loading' ? { state: 'error', message: 'Your new account is not visible yet.' } : prev)
      }
      confirmedRef.current.add(tx.txHash)
      setConfirmed((all) => new Set(all).add(tx.txHash))
      setPending((p) => (p?.txHash === tx.txHash ? null : p))
      setToasts((all) => all.filter((t) => t.tone !== 'info'))
      if (!dialogRef.current) toast({ text: DONE_TEXT[tx.kind], href: isDevnet ? undefined : explorerTxUrl(tx.txHash, targetNetwork) })
    }
    void finalizeConfirmedTx({
      confirm: () => api.awaitConfirmation(tx.txHash),
      refreshAfterConfirm,
      markDone,
    }).catch(async (e) => {
      if (!current()) return
      // With the dialog closed, perform the same final lookup the dialog does on rebuild
      // before re-enabling page buttons, so both ways of waiting end alike.
      if (!dialogRef.current && api.isTxConfirmed) {
        const landed = await api.isTxConfirmed(tx.txHash).catch(() => false)
        if (!current()) return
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
      if (!dialogRef.current) {
        toast({
          tone: 'info',
          text: tx.uncertain
            ? `${tx.kind === 'reclaim' ? 'Move to your wallet' : PENDING_TEXT[tx.kind]} was not seen on chain, but it may still arrive.`
            : safeErrorMessage(e),
          href: isDevnet ? undefined : explorerTxUrl(tx.txHash, targetNetwork),
        })
      }
    })
  }, [refresh, toast, targetNetwork, isDevnet, updateSession])

  const txContext = dialog?.context
  const onSubmitted = useCallback((tx: PendingTx) => {
    if (contextGeneration.current === txContext) track(tx)
  }, [track, txContext])

  // Restore the wallet session and load public pool groups without waiting on the wallet.
  useEffect(() => {
    let live = true
    void (async () => {
      const context = contextGeneration.current
      const current = () => live && contextGeneration.current === context
      const st = api.ensureReady ? await api.ensureReady() : api.getSetupStatus()
      if (!current()) return
      setSetup(st)
      if (!st.deployed || !st.hasProvider) {
        updateSession(null)
        return
      }
      if (sessionRequest.restore) {
        if (st.isDevnet && api.getEpochTiming) {
          void api.getEpochTiming().catch(() => null).then((et) => { if (live) syncDevnetClock(et) })
        } else if (st.isDevnet) {
          syncDevnetClock(null)
        }
        void loadGroups()
      }
      try {
        const [s, p] = await Promise.all([api.getSession(sessionRequest), api.getPendingTx()])
        if (!current()) return
        updateSession(s)
        if (p && (!s || s.network === st.network) && !confirmedRef.current.has(p.txHash)) track(p)
        if (s?.network === st.network) void refresh(s)
      } catch (e) {
        if (!current()) return
        // An unreadable connected wallet isn't a disconnected wallet. Leave pending
        // transactions in storage until the active handle can be checked again.
        updateSession(undefined)
        setLoad({ state: 'error', message: safeErrorMessage(e) })
      }
    })()
    return () => { live = false }
  }, [loadGroups, refresh, track, sessionRequest, syncDevnetClock, updateSession])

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
    let live = true
    let checkingWallet = false
    const poll = setInterval(() => {
      // Don't invalidate a slow required read every eight seconds. Explicit refreshes
      // still supersede a poll, even while it is waiting for the wallet.
      if (checkingWallet || refreshing.current || dialogRef.current || pending !== null) return
      const context = contextGeneration.current
      const generation = refreshGeneration.current
      checkingWallet = true
      void api.getSession({ restore: false }).then((s) => {
        if (!live || contextGeneration.current !== context || refreshGeneration.current !== generation || dialogRef.current) return
        updateSession(s)
        if (s?.network === targetNetwork) void refresh(s, true, true)
      }, () => {
        // Keep the last verified balance until the next poll. Only null means disconnected.
      }).finally(() => { checkingWallet = false })
    }, 8_000)
    return () => { live = false; clearInterval(poll) }
  }, [isDevnet, session, targetNetwork, pending, refresh, updateSession])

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
    const context = contextGeneration.current
    await api.topUpDevnetWallet(10_000)
    const s = await api.getSession()
    if (s && mounted.current && contextGeneration.current === context) {
      updateSession(s)
      if (s.network === targetNetwork) await refresh(s, true, true)
    }
  }, [refresh, targetNetwork, updateSession])

  const ready = load.state === 'ready' ? load.data : null

  const openTx = useCallback((kind: TxKind, { group, afterClose }: Pick<TxCtx, 'group' | 'afterClose'> = {}) => {
    if (!canOpenTxDialog(kind, session, ready) || !session || !ready) return
    const g = group ? ready.groups.find((candidate) => candidate.id === group.id) : defaultGroup(ready.groups)
    const pool = kind === 'open' && g ? startPool(g) : undefined
    if (kind === 'open' && !pool) return
    showDialog({
      kind, key: ++counter.current, context: contextGeneration.current,
      ctx: {
        session, account: ready.account, afterClose,
        group: kind === 'open' ? g : undefined,
        startPool: pool,
        feeBps: setup.feeBps,
      },
    })
  }, [session, ready, setup.feeBps, showDialog])

  const continueToDeposit = (from: OpenDialog) => {
    const expected = from.ctx.session
    if (from.kind !== 'open' || expected.network !== targetNetwork || !sameWallet(sessionRef.current, expected) ||
        dialogRef.current !== from || cancelDepositFollowup.current) return
    const context = contextGeneration.current
    const current = () => mounted.current && contextGeneration.current === context &&
      dialogRef.current === from && cancelDepositFollowup.current === cancel
    const cancel = () => {
      clearTimeout(timer)
      cancelDepositFollowup.current = null
    }
    const fail = (error: string) => {
      if (!current()) return
      cancel()
      setDepositFollowup({ error })
    }
    const timer = setTimeout(() => fail('The account check timed out.'), CONFIRM_REFRESH_TIMEOUT_MS)
    cancelDepositFollowup.current = cancel
    setDepositFollowup('loading')
    // Confirmation invalidates the account cache. On explicit Retry, also drop any stale
    // negative result or in-flight read from the previous attempt.
    if (depositFollowup) api.invalidateCache?.()
    void (async () => {
      let failure = 'Could not check your new account.'
      try {
        const account = await api.getAccount(expected)
        if (!current()) return
        // Recheck CIP-30 after the chain read, including changes made outside Vigil.
        failure = 'Could not check your wallet balance.'
        const s = await api.getSession({ restore: false })
        if (!current()) return
        updateSession(s)
        if (!s || !sameWallet(s, expected)) {
          if (s?.network === targetNetwork) void refresh(s)
          return
        }
        if (account?.status !== 'open' || account.group.id !== from.ctx.group?.id) {
          fail('Your new account is not visible yet.')
          return
        }
        showDialog({
          kind: 'deposit', key: ++counter.current, context,
          ctx: { session: s, account, feeBps: from.ctx.feeBps },
        })
        if (ready?.account?.address !== account.address) void refresh(s, true)
      } catch (e) {
        fail(providerRecoveryMessage(safeErrorMessage(e)) ?? failure)
      }
    })()
  }

  const disconnect = async () => {
    updateSession(null)
    await api.disconnect()
    writeWalletHint(null)
    setMenu(false)
    void loadGroups()
  }

  const actions: Actions = {
    tx: (kind) => openTx(kind),
    open: (group) => openTx('open', { group }),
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
    showDialog(null)
  }

  const pageId: PageId = NAV.find((n) => n.to === path)?.id ?? 'overview'
  const title = NAV.find((n) => n.id === pageId)!.label
  const wrongNetwork = session != null && session.network !== targetNetwork

  const networkBadge = <NetworkBadge network={targetNetwork} isDevnet={isDevnet} wrongNetwork={wrongNetwork} />
  const delegation = delegationLoad.state === 'ready' ? delegationLoad.data : undefined
  const currentEpoch = wrongNetwork ? undefined : delegation?.currentEpoch
  const checkedAt = delegation?.checkedAt
  const publicClock = useMemo(() => {
    if (isDevnet || currentEpoch === undefined || checkedAt === undefined) return null
    const clock = networkEpochClock(targetNetwork)
    return Math.abs(epochAt(clock, Date.parse(checkedAt)).epoch - currentEpoch) <= 1 ? clock : null
  }, [isDevnet, currentEpoch, checkedAt, targetNetwork])
  const walletFailed = session === undefined && load.state === 'error'
  const walletLoading = !walletFailed && (session === undefined || (session !== null && !wrongNetwork && load.state === 'loading'))
  const indexerState = isDevnet ? devnetTime?.indexerState : undefined
  const indexerDown = indexerState === 'stalled' || indexerState === 'unreachable'
  const pauseClock = indexerState !== undefined && indexerState !== 'ok'
  const epochClock = isDevnet ? (liveBlocked || pauseClock ? null : devnetTime?.clock)
    : walletLoading ? undefined : publicClock
  const headerAccount = wrongNetwork ? null : ready?.account
  const accountLabel = headerAccount?.status === 'open' && headerAccount.pool.id ? 'Staked' : 'In account'
  const accountLovelace = headerAccount && (headerAccount.status === 'open' || headerAccount.lovelace > 0n)
    ? headerAccount.lovelace : null
  const address = session?.address
  const stakedText = accountLovelace !== null ? formatAdaBar(accountLovelace) : ''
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

  const onProviderSaved = () => {
    api.invalidateCache?.()
    ++groupsGeneration.current
    updateSession(undefined)
    setProviderOpen(false)
    setSessionRequest({ restore: true })
  }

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
        {indexerDown && (
          <div className="banner" role="alert">
            Local indexer {indexerState}. Run <code>just devnet-recover-store</code>.
          </div>
        )}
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
            <EpochBar clock={epochClock} epoch={isDevnet ? devnetTime?.epoch ?? headerAccount?.currentEpoch ?? currentEpoch : currentEpoch} />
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
              !liveBlocked && !walletFailed && <Button variant={pageId === 'pools' ? 'primary' : 'secondary'} onClick={() => setConnecting(true)}>Connect wallet</Button>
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
          {walletFailed && (
            <Notice tone="bad" title="Could not check your wallet balance." action={
              <Button variant="primary" onClick={() => {
                setLoad({ state: 'loading' })
                setSessionRequest({ restore: false })
              }}>Try again</Button>
            }>{providerRecoveryMessage(load.message)}</Notice>
          )}
          {(!walletFailed || pageId === 'pools') && <AppScreen
            setup={setup}
            pageId={pageId}
            session={session}
            load={load}
            groupsLoad={groupsLoad}
            delegationLoad={delegationLoad}
            actions={actions}
            providerOpen={providerOpen}
            onOpenProvider={() => setProviderOpen(true)}
            onProviderSaved={onProviderSaved}
            onRetryGroups={() => void loadGroups(true)}
            onRetryAccount={() => { if (session) void refresh(session, false, true) }}
            onDisconnect={() => void disconnect()}
          />}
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
            updateSession(s)
            if (s.network === targetNetwork) void refresh(s)
          }} />
      )}
      {providerOpen && (
        <ProviderDialog
          network={targetNetwork}
          onClose={() => setProviderOpen(false)}
          onSaved={onProviderSaved}
        />
      )}
      {dialog && (
        <TxDialog
          key={dialog.key}
          kind={dialog.kind}
          ctx={dialog.ctx}
          liveAccount={dialog.kind === 'deposit' ? undefined : ready?.account}
          isDevnet={isDevnet}
          epochLengthSec={setup.epochLengthSec}
          confirmed={confirmed}
          timedOut={timedOut}
          onSubmitted={onSubmitted}
          onRefreshAccount={session ? () => refresh(session, true, true) : undefined}
          onClose={closeDialog}
          depositFollowup={depositFollowup}
          onNext={(kind) => {
            if (kind === 'deposit' && dialog.kind === 'open') continueToDeposit(dialog)
            else openTx(kind, { afterClose: dialog.kind === 'close' })
          }}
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

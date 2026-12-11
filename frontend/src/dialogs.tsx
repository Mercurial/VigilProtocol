// The connect dialog, provider settings dialog, and the transaction dialog every action goes through:
// review -> sign in wallet -> waiting for the network -> confirmed.
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from './api'
import {
  clearStoredProvider,
  EPOCH_REWARD_CHANGED_MESSAGE,
  FUNDS_CHANGED_MESSAGE,
  KOIOS_PUBLIC_URLS,
  loadStoredProvider,
  type ProviderConfig,
  RECLAIM_BALANCE_CHANGED_MESSAGE,
  REVIEW_EXPIRED_MESSAGE,
  safeErrorMessage,
  saveStoredProvider,
  validateDemeterKey,
} from './api/provider'
import type { Account, Network, PendingTx, Pool, PoolGroup, TxKind, WalletInfo, WalletSession } from './api/types'
import { isDevnetOpenReviewExpired, isEpochRewardChanged, isReviewExpired, isSubmitUncertain, isTxRejected } from './api/types'
import {
  KEEP_IN_WALLET, LOVELACE_PER_ADA, MIN_DEPOSIT, MIN_STAKE_LOVELACE, closeQuote, depositQuote, maxDeposit, openFeeText, openQuote, reclaimQuote,
  wholeAdaText, withdrawQuote,
} from './lib/fees'
import type { Quote } from './lib/fees'
import { adaInputValue, explorerTxUrl, formatAda, formatAdaTrim, formatPoolCount, parseAda, shortHash, truncateMiddle } from './lib/format'
import {
  dialogReqKey,
  initTxDialogState,
  isDialogConfirmReady,
  selectDialogBuild,
  txDialogReducer,
  type TxStep,
} from './txDialogState'
import {
  Ada, AddressAnatomy, Button, Dialog, ExtLink, HealthChip, IconCheck, Notice, Permissions, Receipt, Skeleton, Spinner, Stepper, TxDetails,
} from './ui'
import { PoolLogo } from './PoolLogo'
import { isAutomaticGroup } from './lib/poolChoices'

/* ---------- provider settings (live mode) ---------- */

export function ProviderDialog({
  network,
  onClose,
  onSaved,
}: {
  network: Network
  onClose: () => void
  onSaved: () => void
}) {
  const existing = loadStoredProvider()
  const savedDemeterKey = existing?.kind === 'demeter' ? existing.apiKey : null
  const [kind, setKind] = useState<'demeter' | 'blockfrost' | 'koios'>(
    existing?.kind === 'blockfrost' ? 'blockfrost' : existing?.kind === 'koios' ? 'koios' : 'demeter',
  )
  const [demeterKey, setDemeterKey] = useState('')
  const [projectId, setProjectId] = useState(
    existing?.kind === 'blockfrost' ? existing.projectId : '',
  )
  const [koiosUrl, setKoiosUrl] = useState(existing?.kind === 'koios' ? (existing.url ?? '') : '')
  const [koiosToken, setKoiosToken] = useState(
    existing?.kind === 'koios' ? (existing.token ?? '') : '',
  )
  const [error, setError] = useState<string | null>(null)

  const save = () => {
    setError(null)
    if (kind === 'demeter') {
      const candidate = demeterKey.trim() || (savedDemeterKey ?? '')
      const err = validateDemeterKey(candidate)
      if (err) {
        setError(err)
        return
      }
      saveStoredProvider({ kind: 'demeter', apiKey: candidate })
      onSaved()
      return
    }
    if (kind === 'blockfrost') {
      const id = projectId.trim()
      if (!id) {
        setError('Enter a Blockfrost project ID.')
        return
      }
      if (!id.startsWith(network)) {
        setError(`Use a project ID starting with ${network}.`)
        return
      }
      saveStoredProvider({ kind: 'blockfrost', projectId: id })
      onSaved()
      return
    }
    const cfg: ProviderConfig = {
      kind: 'koios',
      url: koiosUrl.trim() || undefined,
      token: koiosToken.trim() || undefined,
    }
    saveStoredProvider(cfg)
    onSaved()
  }

  const clear = () => {
    clearStoredProvider()
    onSaved()
  }

  return (
    <Dialog
      title="Chain provider"
      onClose={onClose}
      footer={
        <div className="provider-actions">
          <Button variant="primary" size="md" onClick={save}>Save provider</Button>
          {existing && <Button variant="ghost" size="md" onClick={clear}>Clear saved</Button>}
        </div>
      }
    >
      <p className="dialog-note">
        Keys stay in this browser and go only to your provider.
      </p>
      <div className="tabs" role="tablist" aria-label="Provider type">
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'demeter'}
          className={kind === 'demeter' ? 'is-active' : ''}
          onClick={() => { setKind('demeter'); setError(null) }}
        >
          Demeter
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'blockfrost'}
          className={kind === 'blockfrost' ? 'is-active' : ''}
          onClick={() => { setKind('blockfrost'); setError(null) }}
        >
          Blockfrost
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'koios'}
          className={kind === 'koios' ? 'is-active' : ''}
          onClick={() => { setKind('koios'); setError(null) }}
        >
          Koios
        </button>
      </div>

      {kind === 'demeter' ? (
        <>
          <div className="field">
            <div className="field-top">
              <label htmlFor="demeter-api-key">Demeter API key</label>
              {savedDemeterKey && <span className="field-hint">Saved</span>}
            </div>
            <div className="field-box">
              <input
                id="demeter-api-key"
                type="password"
                autoComplete="off"
                placeholder={savedDemeterKey ? '••••••••••••' : undefined}
                value={demeterKey}
                onChange={(e) => setDemeterKey(e.target.value)}
              />
            </div>
          </div>
        </>
      ) : kind === 'blockfrost' ? (
        <div className="field">
          <div className="field-top">
            <label htmlFor="bf-project-id">Blockfrost project ID</label>
          </div>
          <div className="field-box">
            <input
              id="bf-project-id"
              type="password"
              autoComplete="off"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <div className="field-top">
              <label htmlFor="koios-token">Koios token · optional</label>
            </div>
            <div className="field-box">
              <input
                id="koios-token"
                type="password"
                autoComplete="off"
                value={koiosToken}
                onChange={(e) => setKoiosToken(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <div className="field-top">
              <label htmlFor="koios-url">Koios URL · optional</label>
            </div>
            <div className="field-box">
              <input
                id="koios-url"
                type="url"
                autoComplete="off"
                placeholder={KOIOS_PUBLIC_URLS[network]}
                value={koiosUrl}
                onChange={(e) => setKoiosUrl(e.target.value)}
              />
            </div>
          </div>
        </>
      )}

      {error && <Notice tone="bad" title="Invalid provider settings">{error}</Notice>}
    </Dialog>
  )
}

/* ---------- connect ---------- */

const BUILT_IN_WALLET = 'vigil-devnet'
/** How long the "Connected" state stays on screen before the dialog hands over. */
const CONNECTED_HOLD_MS = 900
/** After this long the working line admits it is still waiting. */
const SLOW_CONNECT_MS = 8000

/** The label carries a parenthetical for assistive tech and tests; the row shows the name only. */
const shortWalletName = (name: string): string => name.split(' (')[0]!

function WalletMark({ builtIn, name }: { builtIn: boolean; name: string }) {
  if (!builtIn) return <span className="wallet-mark" aria-hidden="true">{name[0]}</span>
  return (
    <span className="wallet-mark is-built-in" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.5 6.5v8a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 15 7H5a1.5 1.5 0 0 1-1.5-1.5A1.5 1.5 0 0 1 5 4h9.5" />
        <path d="M13.4 11.5h.1" strokeWidth="2" />
      </svg>
    </span>
  )
}

export function ConnectDialog({
  network = 'preprod',
  isDevnet = false,
  onClose,
  onConnected,
}: {
  network?: Network
  isDevnet?: boolean
  onClose: () => void
  onConnected: (s: WalletSession) => void
}) {
  const [wallets, setWallets] = useState<WalletInfo[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [slow, setSlow] = useState(false)
  const [done, setDone] = useState<WalletSession | null>(null)
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null)
  const handOver = useRef<{ timer: ReturnType<typeof setTimeout>; fire: () => void } | null>(null)
  useEffect(() => {
    let live = true
    void api.detectWallets().then((w) => {
      if (!live) return
      // Never render the built-in devnet wallet off the local devnet.
      setWallets(isDevnet ? w : w.filter((item) => item.id !== BUILT_IN_WALLET))
    })
    return () => { live = false }
  }, [isDevnet])
  useEffect(() => {
    if (busy === null || done) return
    const t = setTimeout(() => setSlow(true), SLOW_CONNECT_MS)
    return () => { clearTimeout(t); setSlow(false) }
  }, [busy, done])
  // A session that connected is never dropped: closing the dialog during the hold hands it over at once.
  useEffect(() => () => {
    if (!handOver.current) return
    clearTimeout(handOver.current.timer)
    handOver.current.fire()
  }, [])
  const connect = async (id: string) => {
    if (busy !== null) return
    setBusy(id)
    setFailed(null)
    try {
      const session = await api.connect(id)
      const fire = () => { handOver.current = null; onConnected(session) }
      handOver.current = { timer: setTimeout(fire, CONNECTED_HOLD_MS), fire }
      setDone(session)
    } catch (e) {
      setFailed({ id, message: safeErrorMessage(e) })
      setBusy(null)
    }
  }
  const busyWallet = wallets?.find((w) => w.id === busy)
  const working = !busyWallet || done ? ''
    : busyWallet.id !== BUILT_IN_WALLET ? `Approve in ${busyWallet.name}`
      : slow ? 'Still adding test ADA' : 'Adding test ADA'
  return (
    <Dialog title="Connect a wallet" onClose={onClose}>
      {wallets === null && (
        <div className="wallets" aria-hidden="true">
          {[0, 1].map((i) => <div className="wallet-row" key={i}><Skeleton w={40} h={40} /><Skeleton w={120} h={16} /></div>)}
        </div>
      )}
      {wallets?.length === 0 && (
        <Notice tone="warn" title="No wallet found">
          Install Lace, Eternl or Typhon, set it to {network}, then reload.
        </Notice>
      )}
      {wallets && wallets.length > 0 && (
        <div className="wallets">
          {wallets.map((w) => {
            const builtIn = w.id === BUILT_IN_WALLET
            const isBusy = busy === w.id
            const isDone = isBusy && done !== null
            const sub = isDone ? <Ada lovelace={done.lovelace} short />
              : isBusy ? working
                : builtIn ? 'Test keys, kept in this browser' : null
            return (
              <button
                type="button"
                className={`wallet-row${isDone ? ' is-done' : isBusy ? ' is-busy' : ''}`}
                key={w.id}
                aria-label={w.name}
                aria-describedby={`${sub ? `wallet-${w.id}-sub ` : ''}wallet-${w.id}-state`}
                aria-busy={isBusy && !isDone ? true : undefined}
                aria-disabled={isBusy ? true : undefined}
                disabled={busy !== null && !isBusy}
                onClick={() => void connect(w.id)}
              >
                <WalletMark builtIn={builtIn} name={w.name} />
                <span className="wallet-text">
                  <span className="wallet-name">{shortWalletName(w.name)}</span>
                  {sub && <span className="wallet-sub" id={`wallet-${w.id}-sub`}>{sub}</span>}
                </span>
                <span className="wallet-state" id={`wallet-${w.id}-state`}>
                  {isDone ? <span className="chip chip-ok"><IconCheck size={12} />Connected</span>
                    : isBusy ? <Spinner size={16} />
                      : <span className="chip chip-neutral">{builtIn ? 'Built-in' : 'Detected'}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}
      <span className="sr-only" role="status">{done ? 'Connected' : working}</span>
      {failed && (
        <FailureNotice
          title="Could not connect"
          action={<button type="button" className="btn btn-sm" onClick={() => void connect(failed.id)}>Try again</button>}
          message={failed.message}
        />
      )}
      {!isDevnet && <p className="dialog-note">Every transaction needs your approval in the wallet.</p>}
    </Dialog>
  )
}

/* ---------- transactions ---------- */

export type { TxStep }
/** The figures the dialog was opened with. Frozen, so "confirmed" still shows what was agreed. */
export interface TxCtx {
  session: WalletSession
  account: Account | null
  /** open only */
  group?: PoolGroup
  startPool?: Pool
  feeBps?: number
  bindDepositToAccount?: boolean
}

const TITLES: Record<TxKind, string> = {
  open: 'Open a Vigil account',
  deposit: 'Deposit ADA',
  withdraw: 'Withdraw rewards',
  reclaim: 'Withdraw ADA',
  close: 'Close account',
}

function AmountField({ label, value, onChange, hint, error, chip, onChip, autoFocus }: {
  label: string; value: string; onChange: (v: string) => void; hint: ReactNode; error: string | null
  chip: string; onChip: () => void; autoFocus?: boolean
}) {
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <div className="field-top">
        <label htmlFor="amount">{label}</label>
        <span className="field-hint">{hint}</span>
      </div>
      <div className="field-box">
        <input id="amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={value} autoFocus={autoFocus}
          aria-invalid={error ? true : undefined} aria-describedby={error ? 'amount-error' : undefined}
          onChange={(e) => onChange(e.target.value)} />
        <span className="field-unit">ADA</span>
        <button type="button" className="chipbtn" onClick={onChip}>{chip}</button>
      </div>
      {error && <p className="field-error" id="amount-error">{error}</p>}
    </div>
  )
}

function FailureNotice({ title, action, message }: { title: string; action?: ReactNode; message: string }) {
  const command = message.match(/Start it with `just dev`, then try again\.|Run `just build` first\./)?.[0]
  return (
    <>
      <Notice tone="bad" title={title} action={action}>
        {command ? message.replace(command, '').replace(/ {2,}/g, ' ').trim() : message}
      </Notice>
      {command && <TxDetails><p>{command}</p></TxDetails>}
    </>
  )
}

function TxState({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="txstate">
      <div className="txstate-icon">{icon}</div>
      <h3>{title}</h3>
      {children}
    </div>
  )
}

const EMPTY_HASH_SET: ReadonlySet<string> = new Set()

export function TxDialog({
  kind,
  ctx,
  liveAccount,
  isDevnet,
  confirmed,
  timedOut = EMPTY_HASH_SET,
  onSubmitted,
  onRefreshAccount,
  onClose,
  onNext,
  depositFollowup,
}: {
  kind: TxKind
  ctx: TxCtx
  /** latest refreshed account while still in review; frozen once signing starts */
  liveAccount?: Account | null
  isDevnet?: boolean
  epochLengthSec?: number
  /** hashes of transactions the network has confirmed */
  confirmed: ReadonlySet<string>
  /** hashes of transactions whose confirmation wait ran out without being seen */
  timedOut?: ReadonlySet<string>
  onSubmitted: (tx: PendingTx) => void
  onRefreshAccount?: () => Promise<void> | void
  onClose: () => void
  onNext: (kind: TxKind) => void
  depositFollowup?: 'loading' | { error: string }
}) {
  const { session } = ctx
  const builtIn = session.walletId === BUILT_IN_WALLET
  const [lockedAccount, setLockedAccount] = useState<Account | null>(null)
  const [state, dispatch] = useReducer(txDialogReducer, undefined, () => initTxDialogState())
  const account = (state.signing || state.tx || state.checkingTx ? lockedAccount : null) ?? liveAccount ?? ctx.account
  const closed = account?.status === 'closed'
  const [text, setText] = useState(() => (kind === 'reclaim' && account && closed ? adaInputValue(account.lovelace) : ''))

  const [maxSelected, setMaxSelected] = useState(kind === 'reclaim' && closed)
  const needsAmount = kind === 'deposit' || kind === 'reclaim'
  const most = kind === 'deposit' ? maxDeposit(session.lovelace) : account?.lovelace ?? 0n
  const parsed = maxSelected ? (most > 0n ? most : null) : needsAmount ? parseAda(text) : null
  let amountError: string | null = null
  if (needsAmount && !maxSelected && text.trim() !== '') {
    if (parsed === null) amountError = 'Enter an amount, for example 250.5.'
    else if (kind === 'deposit' && parsed < MIN_DEPOSIT) amountError = `Minimum deposit is ${wholeAdaText(MIN_DEPOSIT)} ADA.`
    else if (kind === 'deposit' && parsed > most)
      amountError = `You can deposit up to ${formatAda(most)} ADA. ${wholeAdaText(KEEP_IN_WALLET)} ADA stays for fees.`
    else if (kind === 'reclaim' && parsed === 0n) amountError = 'Enter an amount above zero.'
    else if (kind === 'reclaim' && parsed > most) amountError = `Your account holds ${formatAda(most)} ADA.`
    else if (kind === 'reclaim' && most - parsed > 0n && most - parsed < LOVELACE_PER_ADA)
      amountError = 'Leave at least 1 ADA, or withdraw everything.'
  }
  const amount = needsAmount && parsed !== null && !amountError ? parsed : null
  const reclaimAll = kind === 'reclaim' && amount !== null && (maxSelected || amount === most)
  const depositAccountAddress = ctx.bindDepositToAccount ? ctx.account?.address : undefined
  const { address, network, walletId } = session
  const depositTarget = useMemo(() => depositAccountAddress ? { accountAddress: depositAccountAddress, walletId, network, address } : undefined,
    [depositAccountAddress, walletId, network, address])
  const groupId = ctx.group?.id
  const startPoolId = ctx.startPool?.id
  const accountRev = account
    ? `${account.status}:${account.lovelace}:${account.rewardsLovelace}:${account.currentEpoch}`
    : ''
  const reqKey = dialogReqKey({ kind, amount, groupId, startPoolId, accountRev, buildRev: state.buildRev })
  const openExpired = state.notice === 'openExpired'
  const submitted = state.tx !== null
  const checking = state.checkingTx !== null
  const waitingTx = state.checkingTx ?? state.tx
  const uncertainTx = state.uncertainTx

  // When an in-flight confirmation wait elapses without seeing the tx, move back to review with the
  // "not seen" notice and allow one final lookup + rebuild.
  useEffect(() => {
    if (waitingTx && !confirmed.has(waitingTx.txHash) && timedOut.has(waitingTx.txHash)) {
      dispatch({ type: 'wait_timed_out', tx: waitingTx })
    }
  }, [waitingTx, confirmed, timedOut])

  // Build the transaction once for review; the exact built tx is what gets signed.
  // Dependencies are primitives only (`account` identity and `signing` are excluded) so a refresh
  // with unchanged values never triggers a needless rebuild, while any decline/error bumps `buildRev`.
  // While checking an unknown-outcome tx, no rebuild runs and Confirm stays disabled.
  useEffect(() => {
    if (submitted || checking || state.refreshing || openExpired) return
    if (needsAmount && amount === null) return
    let live = true
    dispatch({ type: 'build_started', key: reqKey })
    const timer = setTimeout(() => {
      void (async () => {
        if (uncertainTx && api.isTxConfirmed) {
          const landed = await api.isTxConfirmed(uncertainTx.txHash).catch(() => false)
          if (!live) return
          if (landed) {
            dispatch({ type: 'uncertain_confirmed', tx: uncertainTx })
            onSubmitted(uncertainTx)
            return
          }
        }
        const opts =
          kind === 'open'
            ? { groupId, poolId: startPoolId }
            : kind === 'reclaim' && amount !== null
              ? { lovelace: reclaimAll ? ('all' as const) : amount }
              : amount !== null
                ? { lovelace: amount, ...(depositTarget ? { depositTarget } : {}) }
                : undefined
        try {
          const built = await api.buildTx(kind, opts)
          if (live) dispatch({ type: 'build_ok', key: reqKey, built })
        } catch (e) {
          if (live) dispatch({ type: 'build_err', key: reqKey, error: safeErrorMessage(e) })
        }
      })()
    }, needsAmount ? 350 : 0)
    return () => { live = false; clearTimeout(timer) }
  }, [kind, needsAmount, amount, reclaimAll, groupId, startPoolId, reqKey, submitted, checking, state.refreshing, openExpired, uncertainTx, onSubmitted, depositTarget])

  const readyToBuild = !needsAmount || amount !== null
  const { built, buildError } = selectDialogBuild(state, reqKey, readyToBuild)
  const nf = built?.networkFeeLovelace ?? null
  const builtFee = built?.vigilFeeLovelace
  const builtRewards = built?.withdrawnLovelace
  const reclaimed = built?.reclaimAmounts
  const reviewedReclaim = reclaimed?.grossLovelace ?? amount

  let quote: Quote
  if (kind === 'open' || !account) quote = openQuote(nf)
  else if (kind === 'deposit') quote = depositQuote(account, amount, nf)
  else if (kind === 'withdraw') quote = withdrawQuote(account, nf, builtFee, builtRewards)
  else if (kind === 'reclaim') quote = reclaimQuote(account, reviewedReclaim, nf, reclaimAll)
  else quote = closeQuote(account, nf, builtFee, builtRewards)

  const rewards = builtRewards ?? account?.rewardsLovelace ?? 0n
  const nothingArrives = kind === 'withdraw' && quote.totalLovelace !== null && quote.totalLovelace <= 0n
  const ready = isDialogConfirmReady({ state, reqKey, kind, needsAmount, amount, rewards, nothingArrives })

  const activeTx = state.tx ?? state.checkingTx
  const step: TxStep =
    activeTx && confirmed.has(activeTx.txHash)
      ? 'confirmed'
      : state.tx
        ? 'pending'
        : state.signing
          ? 'signing'
          : 'review'
  const seen = activeTx?.lovelace ?? (kind === 'deposit' ? amount : quote.totalLovelace) ?? 0n

  const submit = async () => {
    if (reclaimAll) setMaxSelected(true)
    setLockedAccount(account)
    dispatch({ type: 'submit_start' })
    try {
      let res
      if (kind === 'open') res = await api.open(ctx.group!.id, ctx.startPool!.id)
      else if (kind === 'deposit') res = depositTarget ? await api.deposit(amount!, depositTarget) : await api.deposit(amount!)
      else if (kind === 'withdraw') res = await api.withdraw()
      else if (kind === 'reclaim') {
        const requested = reclaimAll ? 'all' : amount!
        res = reclaimed ? await api.reclaim(requested, reclaimed) : await api.reclaim(requested)
      }
      else res = await api.close()
      const sent: PendingTx = {
        kind, txHash: res.txHash,
        lovelace: kind === 'open' ? undefined : kind === 'deposit' ? amount! : quote.totalLovelace ?? undefined,
      }
      dispatch({ type: 'submit_ok', tx: sent })
      onSubmitted(sent)
    } catch (e) {
      if (isSubmitUncertain(e)) {
        const txHash = e.txHash
        if (txHash) {
          const sent: PendingTx = {
            kind,
            txHash,
            lovelace: kind === 'open' ? undefined : kind === 'deposit' ? amount! : quote.totalLovelace ?? undefined,
            uncertain: true,
          }
          dispatch({ type: 'submit_uncertain', tx: sent, error: e.message })
          onSubmitted(sent)
          return
        }
        setLockedAccount(null)
        dispatch({ type: 'submit_uncertain', tx: null, error: e.message })
        return
      }
      setLockedAccount(null)
      if (isTxRejected(e)) {
        dispatch({ type: 'submit_rejected' })
      } else if (depositTarget && isReviewExpired(e)) {
        dispatch({ type: 'submit_open_expired', error: safeErrorMessage(e) })
      } else if (isDevnetOpenReviewExpired(e)) {
        dispatch({ type: 'submit_open_expired', error: e.message })
        try {
          await onRefreshAccount?.()
        } catch {
          // Refresh is best effort; the user still has to close this review.
        }
      } else if (isReviewExpired(e) || isEpochRewardChanged(e)) {
        const willRefresh = Boolean(onRefreshAccount)
        dispatch(isReviewExpired(e)
          ? { type: 'submit_expired', willRefresh, balanceChanged: safeErrorMessage(e) === RECLAIM_BALANCE_CHANGED_MESSAGE }
          : { type: 'submit_epoch_changed', willRefresh })
        if (onRefreshAccount) {
          try {
            await onRefreshAccount()
          } finally {
            dispatch({ type: 'refresh_done' })
          }
        }
      } else {
        dispatch({ type: 'submit_error', error: safeErrorMessage(e) })
      }
    }
  }

  const title = TITLES[kind]
  const primaryLabel =
    kind === 'open' ? 'Open account'
    : kind === 'deposit' ? (amount ? `Deposit ${formatAdaTrim(amount)} ADA` : 'Deposit')
    : kind === 'withdraw' ? 'Withdraw rewards'
    : kind === 'reclaim' ? (reviewedReclaim ? `Withdraw ${formatAdaTrim(reviewedReclaim)} ADA` : 'Withdraw')
    : 'Close account'

  /* ----- review bodies ----- */
  let review: ReactNode = null
  if (kind === 'open' && ctx.group && ctx.startPool) {
    const g = ctx.group, p = ctx.startPool
    const automatic = isAutomaticGroup(g)
    review = (
      <>
        <dl className="kv">
          <div><dt>Pools</dt><dd>{automatic ? 'Automatic' : <>{g.name} <span className="muted">· {formatPoolCount(g.pools.length)}</span></>}</dd></div>
          <div className="tx-start-pool">
            <dt>Starts in</dt>
            <dd><PoolLogo id={p.id} ticker={p.ticker} size={20} /><strong>{p.ticker}</strong> <span className="muted tx-start-pool-name">{p.name}</span> <HealthChip pool={p} /></dd>
          </div>
        </dl>
        <p className="dialog-lead">Your ADA stays yours. Vigil can only move your stake to a pool in this group.</p>
        <Receipt quote={quote} />
        <TxDetails>
          {automatic && <p>Pool group: {g.name} · {formatPoolCount(g.pools.length)}, Vigil&apos;s default group.</p>}
          <p>Vigil picked the eligible pool with the best estimated return. Estimates are not a promise of rewards.</p>
          <p>Vigil moves accounts holding at least {wholeAdaText(MIN_STAKE_LOVELACE)} ADA.</p>
          <p>A group&apos;s pools can change, after a delay.</p>
          <p>{openFeeText(ctx.feeBps)}</p>
          <Permissions compact />
        </TxDetails>
      </>
    )
  } else if (kind === 'deposit' && account) {
    review = (
      <>
        <AmountField label="Amount" value={text} onChange={setText} error={amountError} autoFocus
          hint={<>In wallet: <Ada lovelace={session.lovelace} /></>}
          chip="Max" onChip={() => setText(adaInputValue(most))} />
        {amount !== null && account.lovelace + amount < MIN_STAKE_LOVELACE && (
          <p className="dialog-note">Below {wholeAdaText(MIN_STAKE_LOVELACE)} ADA, Vigil does not move the account.</p>
        )}
        <Receipt quote={quote} idle={amount === null} />
        <TxDetails>
          <div className="dialog-block">
            <h4>Where it goes</h4>
            <AddressAnatomy address={account.address} network={session.network} compact />
          </div>
          <p>Your wallet may not list this ADA. It is at your account address.</p>
        </TxDetails>
      </>
    )
  } else if (kind === 'withdraw' && account) {
    review = (
      <>
        <Receipt quote={quote} />
        {rewards === 0n ? (
          <Notice tone="info" title="No rewards yet">The first arrive 3 to 4 epochs after a deposit.</Notice>
        ) : nothingArrives && (
          <Notice tone="warn" title="Nothing would arrive">The fees are larger than these rewards.</Notice>
        )}
        <TxDetails>
          <p>{account.feeBps / 100}% of withdrawn rewards. Never below {formatAda(account.minFeeLovelace)} ADA, the smallest payment Cardano allows.</p>
        </TxDetails>
      </>
    )
  } else if (kind === 'reclaim' && account) {
    review = (
      <>
        <AmountField label="Amount" value={reclaimAll ? adaInputValue(reviewedReclaim ?? most) : text}
          onChange={(value) => { setMaxSelected(false); setText(value) }} error={amountError} autoFocus={!closed}
          hint={<>In account: <Ada lovelace={(reclaimAll ? reclaimed?.grossLovelace : undefined) ?? account.lovelace} /></>}
          chip="Max" onChip={() => { setMaxSelected(true); setText(adaInputValue(most)) }} />
        <Receipt quote={quote} idle={amount === null} />
        {(closed || reclaimAll) && (
          <TxDetails><p>{closed ? 'Your wallet signs alone.' : 'Account stays open. Rewards remain.'}</p></TxDetails>
        )}
      </>
    )
  } else if (kind === 'close' && account) {
    review = (
      <>
        <ol className="twostep">
          <li className="is-now">
            <span className="twostep-n">1</span>
            <div>
              <strong>Close the account <span className="tag">now</span></strong>
            </div>
          </li>
          <li>
            <span className="twostep-n">2</span>
            <div>
              <strong>Withdraw your ADA <span className="tag tag-quiet">next</span></strong>
            </div>
          </li>
        </ol>
        <Receipt quote={quote} />
        {account.lovelace > 0n && <p className="dialog-note">This ADA stops earning. Withdraw it next.</p>}
        <TxDetails>
          <p>Vigil stops managing your stake.</p>
        </TxDetails>
      </>
    )
  }

  /* ----- confirmed bodies ----- */
  let done: ReactNode = null
  let next: ReactNode = null
  if (kind === 'open') {
    done = <p>Delegated to <strong>{ctx.startPool?.ticker}</strong>.</p>
    next = <Button variant="primary" size="lg" block busy={depositFollowup === 'loading'} onClick={() => onNext('deposit')}>
      {depositFollowup === 'loading' ? 'Checking account' : depositFollowup ? 'Try again' : 'Deposit ADA'}
    </Button>
  } else if (kind === 'deposit') {
    done = <p><Ada lovelace={seen} /> is in your account. Rewards start in 3 to 4 epochs.</p>
  } else if (kind === 'withdraw') {
    done = <p><Ada lovelace={seen} /> sent to your wallet.</p>
  } else if (kind === 'reclaim') {
    done = <p>Net to your wallet: <Ada lovelace={seen} sign={seen < 0n ? '−' : undefined} />.</p>
  } else if (account) {
    done = (
      <>
        {seen < 0n
          ? <p>Net to your wallet: <Ada lovelace={seen} sign="−" />.</p>
          : <p><Ada lovelace={seen} /> returned to your wallet.</p>}
        {account.lovelace > 0n && (
          <Notice tone="warn" title={`${formatAda(account.lovelace)} ADA is still at your account address`} />
        )}
      </>
    )
    if (account.lovelace > 0n)
      next = <Button variant="primary" size="lg" block onClick={() => onNext('reclaim')}>Withdraw {formatAda(account.lovelace)} ADA</Button>
  }
  const doneTitle: Record<TxKind, string> = {
    open: 'Your Vigil account is open',
    deposit: 'Deposit confirmed',
    withdraw: 'Rewards withdrawn',
    reclaim: 'ADA withdrawn',
    close: 'Your account is closed',
  }

  const stepIndex = { review: 0, signing: 1, pending: 2, confirmed: 3 }[step]
  const footer =
    openExpired ? (
      <Button variant="primary" size="lg" block onClick={onClose}>Close review</Button>
    ) : step === 'review' ? (
      <>
        <Button variant="primary" size="lg" block disabled={!ready} onClick={() => void submit()}>{primaryLabel}</Button>
        {builtIn && <p className="dialog-note dialog-signing-note">Devnet wallet signs without a prompt.</p>}
      </>
    ) : step === 'signing' ? (
      <Button variant="primary" size="lg" block busy>{builtIn ? 'Signing' : `Waiting for ${session.walletName}`}</Button>
    ) : step === 'pending' ? (
      <Button size="lg" block onClick={onClose}>Close</Button>
    ) : (
      <>
        {next}
        <Button size="lg" block variant={next ? 'ghost' : 'primary'} onClick={onClose}>{next ? 'Not now' : 'Done'}</Button>
      </>
    )

  return (
    <Dialog title={title} onClose={onClose} footer={footer} wide={kind === 'open' && step === 'review'}>
      <Stepper active={stepIndex} />
      {step === 'review' && (
        <>
          {state.notice === 'rejected' && <Notice tone="warn" title="Declined in your wallet">Nothing was sent.</Notice>}
          {state.notice === 'balanceChanged' && <Notice tone="warn" title={RECLAIM_BALANCE_CHANGED_MESSAGE} />}
          {state.notice === 'expired' && (
            <Notice tone="warn" title={REVIEW_EXPIRED_MESSAGE}>
              Check the new amounts.
            </Notice>
          )}
          {state.notice === 'epochChanged' && (
            <Notice tone="warn" title={EPOCH_REWARD_CHANGED_MESSAGE}>
              Check the new amounts.
            </Notice>
          )}
          {buildError && (
            <FailureNotice title="Could not build the transaction" message={buildError}
              action={<Button size="sm" onClick={() => dispatch({ type: 'retry_build' })}>Try again</Button>} />
          )}
          {state.notice === 'uncertain' && (
            <Notice tone="warn" title="The transaction may have been sent"
              action={state.checkingTx ? <Spinner size={14} /> : undefined}>
              {state.checkingTx ? (
                <>
                  Checking the network. Do not sign again yet.{' '}
                  {isDevnet ? <span className="mono">{shortHash(state.checkingTx.txHash)}</span>
                    : <ExtLink href={explorerTxUrl(state.checkingTx.txHash, session.network)}>
                      <span className="mono">{shortHash(state.checkingTx.txHash)}</span>
                    </ExtLink>}
                </>
              ) : 'Check your wallet before signing again.'}
            </Notice>
          )}
          {state.notice === 'uncertainNotFound' && state.uncertainTx && (
            <Notice tone="warn" title="Transaction not seen on chain">
              {isDevnet ? 'It may still arrive. Wait before signing again.' : 'It may still arrive. Check the explorer before signing again.'}{' '}
              {isDevnet ? <span className="mono">{shortHash(state.uncertainTx.txHash)}</span>
                : <ExtLink href={explorerTxUrl(state.uncertainTx.txHash, session.network)}>
                  <span className="mono">{shortHash(state.uncertainTx.txHash)}</span>
                </ExtLink>}
            </Notice>
          )}
          {openExpired && <Notice tone="warn" title={kind === 'open' ? 'Open review expired' : 'Deposit review expired'}>{state.error}</Notice>}
          {!openExpired && state.notice !== 'uncertain' && state.notice !== 'uncertainNotFound' && state.error && (
            <FailureNotice
              title={state.error === FUNDS_CHANGED_MESSAGE ? 'Transaction not accepted' : 'The transaction could not be sent'}
              message={state.error === FUNDS_CHANGED_MESSAGE ? state.error : `${state.error} Your ADA is not affected.`}
            />
          )}
          {!openExpired && review}
        </>
      )}
      {step === 'signing' && (
        <TxState icon={<Spinner size={28} />} title={builtIn ? 'Signing with Devnet wallet' : `Confirm in ${session.walletName}`}>
          {!builtIn && <p>Nothing is sent until you approve.</p>}
          <Receipt quote={quote} />
        </TxState>
      )}
      {step === 'pending' && state.tx && (
        <TxState icon={<Spinner size={28} />} title="Waiting for the network">
          <p>You can close this. The transaction carries on.</p>
          <p className="txhash">Transaction {isDevnet
            ? <span className="mono">{shortHash(state.tx.txHash)}</span>
            : <ExtLink href={explorerTxUrl(state.tx.txHash, session.network)}><span className="mono">{shortHash(state.tx.txHash)}</span></ExtLink>}</p>
        </TxState>
      )}
      {step === 'confirmed' && activeTx && (
        <TxState icon={<span className="okmark"><IconCheck size={22} /></span>} title={doneTitle[kind]}>
          {done}
          {kind === 'open' && depositFollowup && depositFollowup !== 'loading' && (
            <Notice tone="warn" title={depositFollowup.error} />
          )}
          <p className="txhash">Transaction {isDevnet
            ? <span className="mono">{truncateMiddle(activeTx.txHash, 8, 8)}</span>
            : <ExtLink href={explorerTxUrl(activeTx.txHash, session.network)}><span className="mono">{truncateMiddle(activeTx.txHash, 8, 8)}</span></ExtLink>}</p>
        </TxState>
      )}
    </Dialog>
  )
}

// The connect dialog, provider settings dialog, and the transaction dialog every action goes through:
// review -> sign in wallet -> waiting for the network -> confirmed.
import { useEffect, useReducer, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from './api'
import {
  clearStoredProvider,
  EPOCH_REWARD_CHANGED_MESSAGE,
  FUNDS_CHANGED_MESSAGE,
  KOIOS_PUBLIC_URLS,
  loadStoredProvider,
  type ProviderConfig,
  REVIEW_EXPIRED_MESSAGE,
  safeErrorMessage,
  saveStoredProvider,
  validateDemeterKey,
} from './api/provider'
import type { Account, Network, PendingTx, Pool, PoolGroup, TxKind, WalletInfo, WalletSession } from './api/types'
import { isDevnetOpenReviewExpired, isEpochRewardChanged, isReviewExpired, isSubmitUncertain, isTxRejected } from './api/types'
import {
  KEEP_IN_WALLET, LOVELACE_PER_ADA, MIN_DEPOSIT, MIN_STAKE_LOVELACE, closeQuote, depositQuote, maxDeposit, openQuote, reclaimQuote,
  wholeAdaText, withdrawQuote,
} from './lib/fees'
import type { Quote } from './lib/fees'
import { adaInputValue, DEFAULT_EPOCH_LENGTH_SEC, explorerTxUrl, formatAda, formatAdaTrim, formatEpochRange, parseAda, percent, shortHash, truncateMiddle } from './lib/format'
import {
  dialogReqKey,
  initTxDialogState,
  isDialogConfirmReady,
  selectDialogBuild,
  txDialogReducer,
  type TxStep,
} from './txDialogState'
import {
  Ada, AddressAnatomy, Button, Dialog, ExtLink, HealthChip, IconCheck, Notice, Permissions, Receipt, Skeleton, Spinner, Stepper,
} from './ui'
import { PoolLogo } from './PoolLogo'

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
        setError('Enter a Blockfrost project id.')
        return
      }
      if (!id.startsWith(network)) {
        setError(`Blockfrost project id must start with "${network}".`)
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
        Vigil has no backend. Your browser reads chain data and submits signed transactions through a provider you choose.
        Keys are stored only in this browser&apos;s local storage and are never sent anywhere else.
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
              <span className="field-hint">{savedDemeterKey ? `Saved (masked) · ${network}` : network}</span>
            </div>
            <div className="field-box">
              <input
                id="demeter-api-key"
                type="password"
                autoComplete="off"
                placeholder={
                  savedDemeterKey
                    ? '••••••••••••'
                    : 'dmtr_blockfrost1...'
                }
                value={demeterKey}
                onChange={(e) => setDemeterKey(e.target.value)}
              />
            </div>
          </div>
          <p className="dialog-note">
            Create a Cardano {network} Blockfrost port in a Demeter project and paste its API key. The Flexible option needs no card.
          </p>
        </>
      ) : kind === 'blockfrost' ? (
        <div className="field">
          <div className="field-top">
            <label htmlFor="bf-project-id">Blockfrost project id</label>
            <span className="field-hint">{network}</span>
          </div>
          <div className="field-box">
            <input
              id="bf-project-id"
              type="password"
              autoComplete="off"
              placeholder={`${network}...`}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <div className="field-top">
              <label htmlFor="koios-token">Koios bearer token (optional)</label>
              <span className="field-hint">Public tier works without one</span>
            </div>
            <div className="field-box">
              <input
                id="koios-token"
                type="password"
                autoComplete="off"
                placeholder="Optional JWT token"
                value={koiosToken}
                onChange={(e) => setKoiosToken(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <div className="field-top">
              <label htmlFor="koios-url">Koios URL (optional)</label>
              <span className="field-hint">Defaults to public Koios</span>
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
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void api.detectWallets().then((w) => {
      if (!live) return
      // Never render the built-in devnet wallet off the local devnet.
      setWallets(isDevnet ? w : w.filter((item) => item.id !== 'vigil-devnet'))
    })
    return () => { live = false }
  }, [isDevnet])
  const connect = async (id: string) => {
    setBusy(id)
    setError(null)
    try {
      onConnected(await api.connect(id))
    } catch (e) {
      setError(safeErrorMessage(e))
      setBusy(null)
    }
  }
  return (
    <Dialog title="Connect a wallet" onClose={onClose}>
      {wallets === null && <div className="wallets">{[0, 1, 2].map((i) => <div className="wallet-row" key={i}><Skeleton w={120} h={16} /></div>)}</div>}
      {wallets?.length === 0 && (
        <Notice tone="warn" title="No Cardano wallet found in this browser">
          Install Lace, Eternl or Typhon, set it to the {network} network, then reload this page.
        </Notice>
      )}
      {wallets && wallets.length > 0 && (
        <div className="wallets">
          {wallets.map((w) => {
            const isBuiltIn = w.id === 'vigil-devnet'
            return (
              <button type="button" className="wallet-row" key={w.id} disabled={busy !== null} onClick={() => void connect(w.id)}>
                <span className="wallet-initial" aria-hidden="true">{w.name[0]}</span>
                <span className="wallet-name">{w.name}</span>
                <span className="wallet-state">
                  {busy === w.id
                    ? <><Spinner size={14} />{isBuiltIn ? 'Preparing wallet' : `Approve in ${w.name}`}</>
                    : isBuiltIn ? 'Built-in' : 'Detected'}
                </span>
              </button>
            )
          })}
        </div>
      )}
      {error && <Notice tone="bad" title="Could not connect">{error}</Notice>}
      <p className="dialog-note">
        {isDevnet
          ? 'The built-in devnet wallet uses local test keys in this browser and funds itself with 10,000 test ADA from the local devnet faucet.'
          : 'Connecting shares your address and balance with this page. Every transaction still needs your approval in the wallet.'}
      </p>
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
  walletPool?: Pool | null
}

const TITLES: Record<TxKind, string> = {
  open: 'Open a Vigil account',
  deposit: 'Deposit ADA',
  withdraw: 'Withdraw rewards',
  reclaim: 'Move ADA out',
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
  epochLengthSec,
  confirmed,
  timedOut = EMPTY_HASH_SET,
  onSubmitted,
  onRefreshAccount,
  onClose,
  onNext,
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
}) {
  const { session } = ctx
  const [lockedAccount, setLockedAccount] = useState<Account | null>(null)
  const [state, dispatch] = useReducer(txDialogReducer, undefined, () => initTxDialogState())
  const account = (state.signing || state.tx || state.checkingTx ? lockedAccount : null) ?? liveAccount ?? ctx.account
  const effectiveEpochLen = epochLengthSec ?? account?.epochLengthSec ?? DEFAULT_EPOCH_LENGTH_SEC
  const closed = account?.status === 'closed'
  const [text, setText] = useState(() => (kind === 'reclaim' && account && closed ? adaInputValue(account.lovelace) : ''))

  const needsAmount = kind === 'deposit' || kind === 'reclaim'
  const parsed = needsAmount ? parseAda(text) : null
  const most = kind === 'deposit' ? maxDeposit(session.lovelace) : account?.lovelace ?? 0n
  let amountError: string | null = null
  if (needsAmount && text.trim() !== '') {
    if (parsed === null) amountError = 'Enter an amount in ADA with up to 6 decimals, for example 250.5.'
    else if (kind === 'deposit' && parsed < MIN_DEPOSIT) amountError = `Minimum deposit is ${wholeAdaText(MIN_DEPOSIT)} ADA.`
    else if (kind === 'deposit' && parsed > most)
      amountError = `Your wallet has ${formatAda(session.lovelace)} ADA. Keep ${wholeAdaText(KEEP_IN_WALLET)} ADA there for fees: the most you can deposit is ${formatAda(most)} ADA.`
    else if (kind === 'reclaim' && parsed === 0n) amountError = 'Enter an amount above zero.'
    else if (kind === 'reclaim' && parsed > most) amountError = `Your account holds ${formatAda(most)} ADA.`
    else if (kind === 'reclaim' && most - parsed > 0n && most - parsed < LOVELACE_PER_ADA)
      amountError = 'An address cannot hold less than about 1 ADA. Move everything, or leave at least 1 ADA.'
  }
  const amount = needsAmount && parsed !== null && !amountError ? parsed : null
  const accountLovelace = account?.lovelace ?? null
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
            : kind === 'reclaim' && accountLovelace !== null && amount !== null
              ? { lovelace: amount === accountLovelace ? ('all' as const) : amount }
              : amount !== null
                ? { lovelace: amount }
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
  }, [kind, needsAmount, amount, accountLovelace, groupId, startPoolId, reqKey, submitted, checking, state.refreshing, openExpired, uncertainTx, onSubmitted])

  const readyToBuild = !needsAmount || amount !== null
  const { built, buildError } = selectDialogBuild(state, reqKey, readyToBuild)
  const nf = built?.networkFeeLovelace ?? null
  const builtFee = built?.vigilFeeLovelace
  const builtRewards = built?.withdrawnLovelace

  let quote: Quote
  if (kind === 'open' || !account) quote = openQuote(nf)
  else if (kind === 'deposit') quote = depositQuote(account, amount, nf)
  else if (kind === 'withdraw') quote = withdrawQuote(account, nf, builtFee, builtRewards)
  else if (kind === 'reclaim') quote = reclaimQuote(account, amount, nf)
  else quote = closeQuote(account, nf, builtFee, builtRewards)

  const rewards = builtRewards ?? account?.rewardsLovelace ?? 0n
  const nothingArrives = kind === 'withdraw' && quote.totalLovelace === 0n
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
    setLockedAccount(account)
    dispatch({ type: 'submit_start' })
    try {
      let res
      if (kind === 'open') res = await api.open(ctx.group!.id, ctx.startPool!.id)
      else if (kind === 'deposit') res = await api.deposit(amount!)
      else if (kind === 'withdraw') res = await api.withdraw()
      else if (kind === 'reclaim') res = await api.reclaim(amount === account!.lovelace ? 'all' : amount!)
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
      } else if (isDevnetOpenReviewExpired(e)) {
        dispatch({ type: 'submit_open_expired', error: e.message })
        try {
          await onRefreshAccount?.()
        } catch {
          // Refresh is best effort; the user still has to close this review.
        }
      } else if (isReviewExpired(e) || isEpochRewardChanged(e)) {
        const willRefresh = Boolean(onRefreshAccount)
        dispatch({
          type: isReviewExpired(e) ? 'submit_expired' : 'submit_epoch_changed',
          willRefresh,
        })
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

  const title = kind === 'reclaim' && closed ? 'Move ADA to your wallet' : TITLES[kind]
  const primaryLabel =
    kind === 'open' ? 'Open account'
    : kind === 'deposit' ? (amount ? `Deposit ${formatAdaTrim(amount)} ADA` : 'Deposit')
    : kind === 'withdraw' ? 'Withdraw rewards'
    : kind === 'reclaim' ? (amount ? `Move ${formatAdaTrim(amount)} ADA to your wallet` : 'Move to your wallet')
    : 'Close account'

  /* ----- review bodies ----- */
  let review: ReactNode = null
  if (kind === 'open' && ctx.group && ctx.startPool) {
    const g = ctx.group, p = ctx.startPool
    const same = ctx.walletPool?.id === p.id
    review = (
      <>
        <dl className="kv">
          <div><dt>Pool group</dt><dd>{g.name} <span className="muted">({g.pools.length} pools)</span></dd></div>
          <div>
            <dt>Starts in</dt>
            <dd><PoolLogo id={p.id} ticker={p.ticker} size={20} /><strong>{p.ticker}</strong> <span className="muted">{p.name}</span> <HealthChip pool={p} /></dd>
          </div>
        </dl>
        <p className="dialog-note">
          {same
            ? `${p.ticker} is the pool your wallet already uses, and it is healthy, so nothing changes today.`
            : ctx.walletPool
              ? `Your wallet's pool ${ctx.walletPool.ticker} is not a healthy pool in this group, so the account starts in ${p.ticker}, the highest-return eligible pool.`
              : `Your wallet is not delegated, so the account starts in ${p.ticker}, the highest-return eligible pool.`}
        </p>
        <Permissions compact />
        <Receipt quote={quote} />
        <p className="dialog-note">
          Opening moves none of your ADA. You choose how much to deposit in the next step (Vigil&apos;s operator moves accounts with at least {wholeAdaText(MIN_STAKE_LOVELACE)} ADA), and you get the {wholeAdaText(openQuote(0n).lines[0].lovelace!)} ADA deposit back when you close.
        </p>
      </>
    )
  } else if (kind === 'deposit' && account) {
    review = (
      <>
        <AmountField label="Amount" value={text} onChange={setText} error={amountError} autoFocus
          hint={<>In your wallet: <Ada lovelace={session.lovelace} /></>}
          chip="Max" onChip={() => setText(adaInputValue(most))} />
        <Receipt quote={quote} idle={amount === null} />
        <p className="dialog-note">
          Vigil&apos;s operator moves accounts with at least {wholeAdaText(MIN_STAKE_LOVELACE)} ADA. Smaller balances still earn with their current pool.
        </p>
        <div className="dialog-block">
          <h4>Where it goes</h4>
          <AddressAnatomy address={account.address} network={session.network} compact />
        </div>
        <Notice tone="info" title="Your wallet may not show this ADA">
          Some wallets only list ADA at their own stake key. It is still yours: this page and any explorer show it, and only your wallet can move it.
        </Notice>
      </>
    )
  } else if (kind === 'withdraw' && account) {
    review = (
      <>
        <Receipt quote={quote} />
        {rewards === 0n ? (
          <Notice tone="info" title="No rewards yet">The first rewards arrive 3 to 4 epochs after your first deposit.</Notice>
        ) : nothingArrives ? (
          <Notice tone="warn" title="These rewards are smaller than the cost of withdrawing">
            A non-zero fee must meet the ledger minimum output ({formatAda(account.minFeeLovelace)} ADA), so nothing would arrive. Rewards left here keep earning. Waiting costs nothing.
          </Notice>
        ) : (
          <p className="dialog-note">
            The fee is {account.feeBps / 100}% of withdrawn rewards, rounded up, raised to the ledger minimum ({formatAda(account.minFeeLovelace)} ADA) if smaller.
            Withdrawing nothing is free. Rewards left here keep earning.
          </p>
        )}
      </>
    )
  } else if (kind === 'reclaim' && account) {
    const everything = amount !== null && amount === account.lovelace
    review = (
      <>
        <AmountField label="Amount" value={text} onChange={setText} error={amountError} autoFocus={!closed}
          hint={<>In your account: <Ada lovelace={account.lovelace} /></>}
          chip="Everything" onChip={() => setText(adaInputValue(most))} />
        <Receipt quote={quote} idle={amount === null} />
        <p className="dialog-note">
          {closed && everything
            ? 'This sends all ADA from your old account address to your wallet, paying the network fee from the moved ADA. Vigil is not involved: your wallet signs alone.'
            : closed
              ? 'Moving a partial amount needs some ADA in your wallet for the network fee. Vigil is not involved: your wallet signs alone.'
              : everything
                ? 'Moving everything pays the network fee from the moved ADA. Your account stays open and empty; rewards already earned stay withdrawable. To get the deposit back, close the account.'
                : 'Moving a partial amount needs some ADA in your wallet for the network fee. Your wallet signs this alone. ADA you move out stops earning through Vigil; the rest carries on.'}
        </p>
      </>
    )
  } else if (kind === 'close' && account) {
    const stays = account.lovelace
    review = (
      <>
        <ol className="twostep">
          <li className="is-now">
            <span className="twostep-n">1</span>
            <div>
              <strong>Close the account <span className="tag">this transaction</span></strong>
              <span>{rewards > 0n ? 'Your rewards are withdrawn with the fee, your' : 'Your'} {wholeAdaText(account.depositLovelace)} ADA deposit comes back, and Vigil loses control of the stake part.</span>
            </div>
          </li>
          <li>
            <span className="twostep-n">2</span>
            <div>
              <strong>Move your ADA out <span className="tag tag-quiet">next transaction</span></strong>
              <span>
                {stays > 0n
                  ? <><Ada lovelace={stays} /> stays at your account address until you move it. Only your wallet can do that, and it earns nothing while it waits.</>
                  : 'Your account holds no ADA, so there is nothing left to move.'}
              </span>
            </div>
          </li>
        </ol>
        <Receipt quote={quote} />
      </>
    )
  }

  /* ----- confirmed bodies ----- */
  let done: ReactNode = null
  let next: ReactNode = null
  if (kind === 'open') {
    done = <p>Your stake part is delegated to <strong>{ctx.startPool?.ticker}</strong>{ctx.startPool ? `, ${percent(ctx.startPool.saturation)}% saturated` : ''}. Nothing has been deposited yet.</p>
    next = <Button variant="primary" size="lg" block onClick={() => onNext('deposit')}>Deposit ADA</Button>
  } else if (kind === 'deposit') {
    done = <p><Ada lovelace={seen} /> is in your account. It starts earning after 3 to 4 epochs ({formatEpochRange(3, 4, effectiveEpochLen)}).</p>
  } else if (kind === 'withdraw') {
    done = <p><Ada lovelace={seen} /> is on its way to your wallet. Your deposit keeps earning.</p>
  } else if (kind === 'reclaim') {
    done = <p><Ada lovelace={seen} /> is back in your wallet.</p>
  } else if (account) {
    done = (
      <>
        <p><Ada lovelace={seen} /> came back to your wallet. Vigil no longer controls anything.</p>
        {account.lovelace > 0n && (
          <Notice tone="warn" title={`${formatAda(account.lovelace)} ADA is still at your account address`}>
            It is yours and only your wallet can move it, but it earns nothing there.
          </Notice>
        )}
      </>
    )
    if (account.lovelace > 0n)
      next = <Button variant="primary" size="lg" block onClick={() => onNext('reclaim')}>Move {formatAda(account.lovelace)} ADA to your wallet</Button>
  }
  const doneTitle: Record<TxKind, string> = {
    open: 'Your Vigil account is open',
    deposit: 'Deposit confirmed',
    withdraw: 'Rewards withdrawn',
    reclaim: 'ADA moved to your wallet',
    close: 'Your account is closed',
  }

  const stepIndex = { review: 0, signing: 1, pending: 2, confirmed: 3 }[step]
  const footer =
    openExpired ? (
      <Button variant="primary" size="lg" block onClick={onClose}>Close review</Button>
    ) : step === 'review' ? (
      <>
        <Button variant="primary" size="lg" block disabled={!ready} onClick={() => void submit()}>{primaryLabel}</Button>
        {ready && <p className="foot-note">You will confirm in {session.walletName}. Nothing is sent before that.</p>}
      </>
    ) : step === 'signing' ? (
      <Button variant="primary" size="lg" block busy>Waiting for {session.walletName}</Button>
    ) : step === 'pending' ? (
      <Button size="lg" block onClick={onClose}>Close and keep waiting</Button>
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
          {state.notice === 'rejected' && <Notice tone="warn" title="You declined in your wallet">Nothing was sent. You can try again or close this.</Notice>}
          {state.notice === 'expired' && (
            <Notice tone="warn" title={REVIEW_EXPIRED_MESSAGE}>
              Review the updated amounts below before signing again.
            </Notice>
          )}
          {state.notice === 'epochChanged' && (
            <Notice tone="warn" title={EPOCH_REWARD_CHANGED_MESSAGE}>
              Review the updated amounts below before signing again.
            </Notice>
          )}
          {buildError && (
            <Notice tone="bad" title="Could not build transaction"
              action={<Button size="sm" onClick={() => dispatch({ type: 'retry_build' })}>Try again</Button>}>
              {buildError}
            </Notice>
          )}
          {state.notice === 'uncertain' && (
            <Notice tone="warn" title="The transaction may have been sent"
              action={state.checkingTx ? <Spinner size={14} /> : undefined}>
              {state.checkingTx ? (
                <>
                  Checking the network for this transaction. Do not sign another one while we look.{' '}
                  <ExtLink href={explorerTxUrl(state.checkingTx.txHash, session.network)}>
                    <span className="mono">{shortHash(state.checkingTx.txHash)}</span>
                  </ExtLink>
                </>
              ) : (
                state.error
              )}
            </Notice>
          )}
          {state.notice === 'uncertainNotFound' && state.uncertainTx && (
            <Notice tone="warn" title="Transaction not seen on chain">
              This transaction was not seen on chain, but it may still arrive. Check the explorer before signing again.{' '}
              <ExtLink href={explorerTxUrl(state.uncertainTx.txHash, session.network)}>
                <span className="mono">{shortHash(state.uncertainTx.txHash)}</span>
              </ExtLink>
            </Notice>
          )}
          {openExpired && <Notice tone="warn" title="Open review expired">{state.error}</Notice>}
          {!openExpired && state.notice !== 'uncertain' && state.notice !== 'uncertainNotFound' && state.error && (
            <Notice
              tone="bad"
              title={state.error === FUNDS_CHANGED_MESSAGE ? 'Transaction not accepted' : 'The transaction could not be sent'}
            >
              {state.error === FUNDS_CHANGED_MESSAGE ? state.error : `${state.error} Your ADA is not affected.`}
            </Notice>
          )}
          {!openExpired && review}
        </>
      )}
      {step === 'signing' && (
        <TxState icon={<Spinner size={28} />} title={`Confirm in ${session.walletName}`}>
          <p>Check that your wallet shows the same amounts. Nothing is sent until you approve there.</p>
          <Receipt quote={quote} />
        </TxState>
      )}
      {step === 'pending' && state.tx && (
        <TxState icon={<Spinner size={28} />} title="Submitted. Waiting for the network.">
          <p>This usually takes under a minute. You can close this window; the transaction carries on.</p>
          <p className="txhash">Transaction {isDevnet
            ? <span className="mono">{shortHash(state.tx.txHash)}</span>
            : <ExtLink href={explorerTxUrl(state.tx.txHash, session.network)}><span className="mono">{shortHash(state.tx.txHash)}</span></ExtLink>}</p>
        </TxState>
      )}
      {step === 'confirmed' && activeTx && (
        <TxState icon={<span className="okmark"><IconCheck size={22} /></span>} title={doneTitle[kind]}>
          {done}
          <p className="txhash">Transaction {isDevnet
            ? <span className="mono">{truncateMiddle(activeTx.txHash, 8, 8)}</span>
            : <ExtLink href={explorerTxUrl(activeTx.txHash, session.network)}><span className="mono">{truncateMiddle(activeTx.txHash, 8, 8)}</span></ExtLink>}</p>
        </TxState>
      )}
    </Dialog>
  )
}

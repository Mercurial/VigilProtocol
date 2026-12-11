// Pure review/build/submit state machine for TxDialog so the confirm-button guard
// can be unit-tested directly without a DOM harness.
import type { Account, BuiltTx, PendingTx, TxKind, WalletSession } from './api/types'

export type TxStep = 'review' | 'signing' | 'pending' | 'confirmed'
export type TxDialogNotice = 'none' | 'rejected' | 'expired' | 'balanceChanged' | 'openExpired' | 'epochChanged' | 'uncertain' | 'uncertainNotFound'

export interface TxDialogState {
  signing: boolean
  refreshing: boolean
  tx: PendingTx | null
  /** Uncertain (Outcome 3) tx currently being checked on chain; Confirm stays disabled and no rebuild runs. */
  checkingTx: PendingTx | null
  /** Tx whose confirmation wait elapsed without being seen; checked once more on rebuild before calling buildTx. */
  uncertainTx: PendingTx | null
  notice: TxDialogNotice
  error: string | null
  buildRev: number
  build: { key: string; built?: BuiltTx; error?: string } | null
}

export type TxDialogAction =
  | { type: 'build_started'; key: string }
  | { type: 'build_ok'; key: string; built: BuiltTx }
  | { type: 'build_err'; key: string; error: string }
  | { type: 'submit_start' }
  | { type: 'submit_ok'; tx: PendingTx }
  | { type: 'submit_rejected' }
  | { type: 'submit_expired'; willRefresh: boolean; balanceChanged?: boolean }
  | { type: 'submit_open_expired'; error: string }
  | { type: 'submit_epoch_changed'; willRefresh: boolean }
  | { type: 'refresh_done' }
  | { type: 'submit_uncertain'; tx: PendingTx | null; error: string }
  | { type: 'wait_timed_out'; tx: PendingTx }
  | { type: 'uncertain_confirmed'; tx: PendingTx }
  | { type: 'submit_error'; error: string }
  | { type: 'retry_build' }

export function initTxDialogState(): TxDialogState {
  return {
    signing: false,
    refreshing: false,
    tx: null,
    checkingTx: null,
    uncertainTx: null,
    notice: 'none',
    error: null,
    buildRev: 0,
    build: null,
  }
}

export function txDialogReducer(state: TxDialogState, action: TxDialogAction): TxDialogState {
  switch (action.type) {
    case 'build_started':
      // Drop any previous figures immediately when a build starts so the button stays disabled while in flight.
      return { ...state, build: null }
    case 'build_ok':
      return { ...state, build: { key: action.key, built: action.built } }
    case 'build_err':
      return { ...state, build: { key: action.key, error: action.error } }
    case 'submit_start':
      return { ...state, signing: true, checkingTx: null, uncertainTx: null, notice: 'none', error: null }
    case 'submit_ok':
      return { ...state, signing: false, tx: action.tx, checkingTx: null, uncertainTx: null, notice: 'none', error: null }
    case 'submit_rejected':
      return {
        ...state,
        signing: false,
        notice: 'rejected',
        error: null,
        build: null,
        buildRev: state.buildRev + 1,
      }
    case 'submit_expired':
      return {
        ...state,
        signing: false,
        refreshing: action.willRefresh,
        notice: action.balanceChanged ? 'balanceChanged' : 'expired',
        error: null,
        build: null,
        buildRev: state.buildRev + (action.willRefresh ? 0 : 1),
      }
    case 'submit_open_expired':
      return { ...state, signing: false, notice: 'openExpired', error: action.error, build: null }
    case 'submit_epoch_changed':
      return {
        ...state,
        signing: false,
        refreshing: action.willRefresh,
        notice: 'epochChanged',
        error: null,
        build: null,
        buildRev: state.buildRev + (action.willRefresh ? 0 : 1),
      }
    case 'refresh_done':
      return { ...state, refreshing: false, build: null, buildRev: state.buildRev + 1 }
    case 'submit_uncertain':
      return {
        ...state,
        signing: false,
        tx: null,
        checkingTx: action.tx,
        uncertainTx: null,
        notice: 'uncertain',
        error: action.error,
        build: null,
        buildRev: action.tx ? state.buildRev : state.buildRev + 1,
      }
    case 'wait_timed_out':
      return {
        ...state,
        signing: false,
        tx: null,
        checkingTx: null,
        uncertainTx: action.tx,
        notice: 'uncertainNotFound',
        error: null,
        build: null,
        buildRev: state.buildRev + 1,
      }
    case 'uncertain_confirmed':
      return {
        ...state,
        signing: false,
        tx: action.tx,
        checkingTx: null,
        uncertainTx: null,
        notice: 'none',
        error: null,
      }
    case 'submit_error':
      return {
        ...state,
        signing: false,
        notice: 'none',
        error: action.error,
        build: null,
        buildRev: state.buildRev + 1,
      }
    case 'retry_build':
      return { ...state, build: null, buildRev: state.buildRev + 1 }
  }
}

export function dialogReqKey(params: {
  kind: TxKind
  amount: bigint | null
  groupId?: string
  startPoolId?: string
  accountRev: string
  buildRev: number
}): string {
  return `${params.kind}:${params.amount ?? ''}:${params.groupId ?? ''}:${params.startPoolId ?? ''}:${params.accountRev}:${params.buildRev}`
}

export function selectDialogBuild(
  state: TxDialogState,
  reqKey: string,
  readyToBuild: boolean,
): { built: BuiltTx | null; buildError: string | null } {
  if (!readyToBuild || state.notice === 'openExpired' || state.refreshing || state.checkingTx !== null || state.build?.key !== reqKey) {
    return { built: null, buildError: null }
  }
  return {
    built: state.build.built ?? null,
    buildError: state.build.error ?? null,
  }
}

export function isDialogConfirmReady(params: {
  state: TxDialogState
  reqKey: string
  kind: TxKind
  needsAmount: boolean
  amount: bigint | null
  rewards: bigint
  nothingArrives: boolean
}): boolean {
  const readyToBuild = !params.needsAmount || params.amount !== null
  const { built, buildError } = selectDialogBuild(params.state, params.reqKey, readyToBuild)
  return (
    !params.state.signing &&
    !params.state.refreshing &&
    params.state.checkingTx === null &&
    params.state.tx === null &&
    built !== null &&
    !buildError &&
    readyToBuild &&
    !params.nothingArrives &&
    !(params.kind === 'withdraw' && params.rewards === 0n)
  )
}

export const CONFIRM_REFRESH_TIMEOUT_MS = 15_000

/** Wait for tx confirmation, refresh session/account first (bounded so an unresponsive wallet cannot hang Confirmed), then mark confirmed. */
export async function finalizeConfirmedTx(deps: {
  confirm: () => Promise<void>
  refreshAfterConfirm: () => Promise<void>
  markDone: () => void
  refreshTimeoutMs?: number
}): Promise<void> {
  await deps.confirm()
  const timeoutMs = deps.refreshTimeoutMs ?? CONFIRM_REFRESH_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      deps.refreshAfterConfirm(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      }),
    ])
  } catch {
    // A lagging provider read or unresponsive wallet after confirmation must never leave the tx stuck in pending.
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  deps.markDone()
}

/** True only when the dialog has the session/account data required to render its review body. */
export function canOpenTxDialog(
  kind: TxKind,
  session: WalletSession | null | undefined,
  ready: { account: Account | null } | null,
): boolean {
  if (!session || !ready) return false
  if (kind !== 'open' && !ready.account) return false
  return true
}

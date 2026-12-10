// Pure review/build/submit state machine for TxDialog so the confirm-button guard
// can be unit-tested directly without a DOM harness.
import type { Account, BuiltTx, PendingTx, TxKind, WalletSession } from './api/types'

export type TxStep = 'review' | 'signing' | 'pending' | 'confirmed'
export type TxDialogNotice = 'none' | 'rejected' | 'expired' | 'epochChanged' | 'uncertain'

export interface TxDialogState {
  signing: boolean
  refreshing: boolean
  tx: PendingTx | null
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
  | { type: 'submit_expired'; willRefresh: boolean }
  | { type: 'submit_epoch_changed'; willRefresh: boolean }
  | { type: 'refresh_done' }
  | { type: 'submit_uncertain'; error: string }
  | { type: 'submit_error'; error: string }
  | { type: 'retry_build' }

export function initTxDialogState(
  kind: TxKind,
  forced?: TxStep | 'rejected',
  demoHash = '',
): TxDialogState {
  return {
    signing: forced === 'signing',
    refreshing: false,
    tx: forced === 'pending' || forced === 'confirmed' ? { kind, txHash: demoHash } : null,
    notice: forced === 'rejected' ? 'rejected' : 'none',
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
      return { ...state, signing: true, notice: 'none', error: null }
    case 'submit_ok':
      return { ...state, signing: false, tx: action.tx, notice: 'none', error: null }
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
        notice: 'expired',
        error: null,
        build: null,
        buildRev: state.buildRev + (action.willRefresh ? 0 : 1),
      }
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
        notice: 'uncertain',
        error: action.error,
        build: null,
        buildRev: state.buildRev + 1,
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
  if (!readyToBuild || state.refreshing || state.build?.key !== reqKey) {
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
    params.state.tx === null &&
    built !== null &&
    !buildError &&
    readyToBuild &&
    !params.nothingArrives &&
    !(params.kind === 'withdraw' && params.rewards === 0n)
  )
}

/** Wait for tx confirmation, refresh session/account first, then mark confirmed (even if refresh fails). */
export async function finalizeConfirmedTx(deps: {
  confirm: () => Promise<void>
  refreshAfterConfirm: () => Promise<void>
  markDone: () => void
}): Promise<void> {
  await deps.confirm()
  try {
    await deps.refreshAfterConfirm()
  } catch {
    // A lagging provider read after confirmation must never leave the tx stuck in pending.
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

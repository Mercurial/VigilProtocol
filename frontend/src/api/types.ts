// The data contract between the UI and Vigil's API. Lovelace amounts are bigint.
import type { SimPoolState } from 'vigil-off-chain'

export type { SimPoolState }
export type Network = 'preprod' | 'mainnet' | 'preview'
export type PoolHealth = 'healthy' | 'saturated' | 'retiring' | 'retired' | 'ineligible'

export interface PoolEpoch {
  epoch: number
  blocks: number
  activeStake: bigint
  /** return paid to delegators for this epoch, 0.00033 means 0.033% */
  returnRate: number
}

export interface Pool {
  id: string
  ticker: string
  name: string
  health: PoolHealth
  /** 0.61 means 61% saturated */
  saturation: number
  /** 0.02 means 2% */
  margin: number
  fixedCost: bigint
  pledge: bigint
  liveStake?: bigint
  /** epoch the pool retires (retiring) or retired (retired) in */
  retiringEpoch?: number
  /** reason when ineligible for non-saturation/retirement causes (e.g. pledge not met, no blocks) */
  ineligibleReason?: string
  /** annualised mean delegator return over recent completed epochs, matching optimizer / CLI */
  annualisedReturn?: number
  /** true when the pool is not in the account's group and no pool metrics are shown */
  outsideGroup?: boolean
  /** true on the local devnet for the 4 pools running real block-producing nodes */
  producing?: boolean
  /** current simulated state on the local devnet */
  simState?: SimPoolState
  /** oldest first, up to the last completed epoch */
  history: PoolEpoch[]
}

export interface WalletInfo {
  id: string
  name: string
}

export interface WalletSession {
  walletId: string
  walletName: string
  network: Network
  address: string
  lovelace: bigint
}

export interface EpochTiming {
  indexerState?: 'starting' | 'ok' | 'stalled' | 'unreachable' | 'catchingUp'
  epoch: number
  epochSlot: number
  epochLengthSec: number
  observedAtMs: number
}

export interface Delegation {
  pool: Pool | null
  currentEpoch: number
  checkedAt: string
  epochTiming?: EpochTiming
}

export interface PoolGroup {
  id: string
  name: string
  rule: string
  /** in the order the operator would use them today */
  pools: Pool[]
}

export type Advice =
  | { action: 'stay'; reason: string; epoch: number }
  | { action: 'move'; to: Pool; reason: string; epoch: number }

export interface RewardEpoch {
  epoch: number
  lovelace: bigint
  /** ticker of the pool that earned it */
  pool: string
}

export interface Account {
  /** closed: Vigil no longer controls the stake part; ADA may still sit at the address */
  status: 'open' | 'closed'
  address: string
  group: PoolGroup
  pool: Pool
  lovelace: bigint
  stakedLovelace: bigint
  rewardsLovelace: bigint
  feeBps: number
  /** Computed ledger minimum UTxO lovelace for the tagged treasury fee output. */
  minFeeLovelace: bigint
  depositLovelace: bigint
  operatorPaused: boolean
  advice: Advice
  currentEpoch: number
  /** length of one epoch in seconds (432,000 on preprod/mainnet; 60 on local devnet) */
  epochLengthSec?: number
  /** oldest first */
  rewardHistory: RewardEpoch[]
}

export interface ActivityItem {
  txHash: string
  epoch: number
  time?: string
  from: string
  to: string
  /** full canonical bech32 pool id for logo matching when a pool has no ticker */
  fromPoolId?: string
  /** full canonical bech32 pool id for logo matching when a pool has no ticker */
  toPoolId?: string
  reason: string
}

export type TxKind = 'open' | 'deposit' | 'withdraw' | 'reclaim' | 'close'

export interface TxResult {
  txHash: string
}

export interface ReclaimAmounts {
  grossLovelace: bigint
  netLovelace: bigint
}

export interface BuiltTx {
  networkFeeLovelace: bigint
  /** Exact Vigil fee output lovelace from the built tx (for withdraw / close). */
  vigilFeeLovelace?: bigint
  /** Exact rewards withdrawn by the built tx (for withdraw / close). */
  withdrawnLovelace?: bigint
  reclaimAmounts?: ReclaimAmounts
}

export interface DepositTarget {
  walletId: string
  network: Network
  address: string
  accountAddress: string
}

export interface BuildTxOptions {
  lovelace?: bigint | 'all'
  groupId?: string
  poolId?: string
  /** Bind the review to the wallet and destination shown in the dialog. */
  depositTarget?: DepositTarget
}

export interface SetupStatus {
  network: Network
  deployed: boolean
  hasProvider: boolean
  providerLabel: string | null
  /** Fee configured for accounts opened on this deployment. */
  feeBps?: number
  /** true when connected to a local Yaci devnet */
  isDevnet?: boolean
  /** epoch length in seconds (432,000 on preprod/mainnet, 86,400 on preview, 60 on local devnet) */
  epochLengthSec?: number
  /** active operator cool-down in epochs (3 on public networks, 1 on local devnet) */
  cooldownEpochs?: number
  /** tickers of real block-producing pools on the local devnet, from devnet-service config */
  producingTickers?: string[]
  /** true when the local devnet pool simulator / service API is reachable */
  devnetServiceAvailable?: boolean
}

/** A submitted (or possibly submitted), unconfirmed transaction. lovelace is the amount the user sees for it. */
export interface PendingTx {
  kind: TxKind
  txHash: string
  lovelace?: bigint
  /** True when submission did not cleanly confirm acceptance after signing; the app is checking for it on chain. */
  uncertain?: boolean
}

export const TX_REJECTED = 'TxRejected'

/** True when the user declined to sign in the wallet. */
export function isTxRejected(e: unknown): boolean {
  return e instanceof Error && e.name === TX_REJECTED
}

export const EPOCH_REWARD_CHANGED = 'EpochRewardChanged'

/** True when a withdraw/close submit failed because the rewards balance changed after building. */
export function isEpochRewardChanged(e: unknown): boolean {
  return e instanceof Error && e.name === EPOCH_REWARD_CHANGED
}

export const REVIEW_EXPIRED = 'ReviewExpired'

/** True when an action was called without a matching, up-to-date prepared transaction. */
export function isReviewExpired(e: unknown): boolean {
  return e instanceof Error && e.name === REVIEW_EXPIRED
}

export const DEVNET_OPEN_REVIEW_EXPIRED = 'DevnetOpenReviewExpired'

/** True when a devnet Open review needs a new pool selection rather than an automatic rebuild. */
export function isDevnetOpenReviewExpired(e: unknown): e is Error {
  return e instanceof Error && e.name === DEVNET_OPEN_REVIEW_EXPIRED
}

export const SUBMIT_UNCERTAIN = 'SubmitUncertain'

export interface SubmitUncertainError extends Error {
  txHash: string
}

export function createSubmitUncertainError(
  txHash: string,
  message: string,
  cause?: unknown,
): SubmitUncertainError {
  const err = (cause !== undefined ? new Error(message, { cause }) : new Error(message)) as SubmitUncertainError
  err.name = SUBMIT_UNCERTAIN
  err.txHash = txHash
  return err
}

/** True when the transaction was signed and may have reached the network, so its status is unknown. */
export function isSubmitUncertain(e: unknown): e is SubmitUncertainError {
  return e instanceof Error && e.name === SUBMIT_UNCERTAIN
}

export interface VigilApi {
  getSetupStatus(): SetupStatus
  detectWallets(): Promise<WalletInfo[]>
  connect(walletId: string): Promise<WalletSession>
  /** Null if disconnected; rejects if the active wallet cannot be read. Set restore=false to only recheck that handle. */
  getSession(options?: { restore?: boolean }): Promise<WalletSession | null>
  /** A transaction submitted earlier that is not yet confirmed, or null. */
  getPendingTx(): Promise<PendingTx | null>
  disconnect(): Promise<void>
  getDelegation(session: WalletSession): Promise<Delegation>
  getGroups(): Promise<PoolGroup[]>
  /** null if this wallet has no Vigil account */
  getAccount(session: WalletSession): Promise<Account | null>
  getActivity(session: WalletSession): Promise<ActivityItem[]>
  /** Builds the transaction without signing it, so the exact fees can be shown. */
  buildTx(kind: TxKind, options?: bigint | BuildTxOptions): Promise<BuiltTx>
  open(groupId: string, poolId: string): Promise<TxResult>
  deposit(lovelace: bigint, target?: DepositTarget): Promise<TxResult>
  withdraw(): Promise<TxResult>
  /** Sends ADA from the account address back to the wallet. */
  reclaim(lovelace: bigint | 'all', reviewed?: ReclaimAmounts): Promise<TxResult>
  close(): Promise<TxResult>
  awaitConfirmation(txHash: string): Promise<void>
  /** Single non-polling lookup for whether a transaction hash is already visible on chain. */
  isTxConfirmed?(txHash: string): Promise<boolean>
  /** Drop cached reads so the next call fetches fresh chain state (e.g. on Retry or provider change). */
  invalidateCache?(): void
  /** On a local devnet, fetch runtime deployment and epoch metadata from the devnet service. */
  ensureReady?(): Promise<SetupStatus>
  /** On a local devnet, read the current epoch and slot clock for the top-bar countdown. */
  getEpochTiming?(): Promise<EpochTiming | null>
  /** On a local devnet, change a simulated pool's state (`healthy`, `saturated`, `retiring`, `stopped`). */
  setDevnetPoolState?(poolId: string, state: SimPoolState): Promise<void>
  /** On a local devnet, top up the built-in devnet wallet via the faucet (default 10,000 ADA). */
  topUpDevnetWallet?(ada?: number): Promise<void>
}

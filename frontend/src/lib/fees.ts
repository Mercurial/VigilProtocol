// Receipt builders backed by vigil-off-chain's fee functions (zero duplicated fee math).
import {
  calculateFee,
  DEFAULT_FEE_BPS,
  DEFAULT_MIN_STAKE_LOVELACE,
  feeOutputLovelace,
} from 'vigil-off-chain'
import type { Account } from '../api/types'
import {
  DEPOSIT_LOVELACE,
  KEEP_IN_WALLET,
  LOVELACE_PER_ADA,
  MIN_DEPOSIT,
  MIN_WALLET_TO_OPEN,
  MIN_WITHDRAWAL_FEE,
} from './constants'

export {
  DEPOSIT_LOVELACE,
  KEEP_IN_WALLET,
  LOVELACE_PER_ADA,
  MIN_DEPOSIT,
  MIN_WALLET_TO_OPEN,
  MIN_WITHDRAWAL_FEE,
}
export const FEE_BPS = DEFAULT_FEE_BPS
export const MIN_STAKE_LOVELACE = DEFAULT_MIN_STAKE_LOVELACE

export type Sign = '+' | '−'
export interface QuoteLine {
  label: string
  /** null: not known yet */
  lovelace: bigint | null
  sign?: Sign
}
export interface Quote {
  lines: QuoteLine[]
  totalLabel: string
  totalLovelace: bigint | null
  /** a balance that results, shown under the total */
  after?: { label: string; lovelace: bigint | null }
}

const nonNegative = (x: bigint) => (x > 0n ? x : 0n)
const NETWORK = 'Network fee'

export const feeLabel = (feeBps: number = FEE_BPS, floor = false) =>
  floor ? 'Vigil fee (ledger minimum)' : `Vigil fee (${feeBps / 100}%)`

/** Exact withdrawal fee via `vigil-off-chain`: 0 on zero rewards, else `max(ceil(rewards * bps / 10000), minFee)`. */
export function vigilFee(
  rewards: bigint,
  feeBps: number = FEE_BPS,
  minFee: bigint = MIN_WITHDRAWAL_FEE,
): bigint {
  return feeOutputLovelace(rewards, feeBps, minFee)
}

/** True when a non-zero percentage fee is raised to the ledger minimum UTxO value. */
export function feeIsFloor(
  rewards: bigint,
  feeBps: number = FEE_BPS,
  minFee: bigint = MIN_WITHDRAWAL_FEE,
): boolean {
  const raw = calculateFee(rewards, feeBps)
  return raw > 0n && raw < minFee
}

/** nf: the built transaction's network fee, null while it is being built. */
export function openQuote(nf: bigint | null): Quote {
  return {
    lines: [
      { label: 'Refundable deposit', lovelace: DEPOSIT_LOVELACE },
      { label: NETWORK, lovelace: nf },
    ],
    totalLabel: 'Leaves your wallet',
    totalLovelace: nf === null ? null : DEPOSIT_LOVELACE + nf,
  }
}

export function depositQuote(account: Account, amount: bigint | null, nf: bigint | null): Quote {
  return {
    lines: [
      { label: 'Into your account', lovelace: amount },
      { label: NETWORK, lovelace: nf },
    ],
    totalLabel: 'Leaves your wallet',
    totalLovelace: amount === null || nf === null ? null : amount + nf,
    after: { label: 'In your account after', lovelace: amount === null ? null : account.lovelace + amount },
  }
}

export function withdrawQuote(
  account: Account,
  nf: bigint | null,
  builtFee?: bigint,
  builtRewards?: bigint,
): Quote & { feeLovelace: bigint } {
  const r = builtRewards ?? account.rewardsLovelace
  const minFee = account.minFeeLovelace
  const fee = builtFee ?? vigilFee(r, account.feeBps, minFee)
  const floor = fee > 0n && calculateFee(r, account.feeBps) < fee
  return {
    lines: [
      { label: 'Rewards withdrawn', lovelace: r, sign: '+' },
      { label: feeLabel(account.feeBps, floor), lovelace: fee, sign: '−' },
      { label: NETWORK, lovelace: nf, sign: '−' },
    ],
    totalLabel: 'Arrives in your wallet',
    totalLovelace: nf === null ? null : nonNegative(r - fee - nf),
    feeLovelace: fee,
  }
}

/**
 * Moving everything pays the network fee from the moved ADA; moving a part sends
 * the exact amount and pays the network fee from the wallet's own ADA.
 */
export function reclaimQuote(account: Account, amount: bigint | null, nf: bigint | null): Quote {
  const everything = amount !== null && amount === account.lovelace
  return {
    lines: [
      { label: 'Out of your account', lovelace: amount, sign: '+' },
      { label: everything ? NETWORK : `${NETWORK} (paid from wallet)`, lovelace: nf, sign: '−' },
    ],
    totalLabel: 'Arrives in your wallet',
    totalLovelace:
      amount === null || nf === null ? null : everything ? nonNegative(amount - nf) : amount,
    after: { label: 'Left in your account', lovelace: amount === null ? null : nonNegative(account.lovelace - amount) },
  }
}

/** Closing withdraws the remaining rewards and refunds the deposit. The ADA stays at the address. */
export function closeQuote(
  account: Account,
  nf: bigint | null,
  builtFee?: bigint,
  builtRewards?: bigint,
): Quote & { feeLovelace: bigint } {
  const r = builtRewards ?? account.rewardsLovelace
  const minFee = account.minFeeLovelace
  const fee = builtFee ?? vigilFee(r, account.feeBps, minFee)
  const floor = fee > 0n && calculateFee(r, account.feeBps) < fee
  const lines: QuoteLine[] = []
  if (r > 0n) {
    lines.push({ label: 'Rewards withdrawn', lovelace: r, sign: '+' })
    lines.push({ label: feeLabel(account.feeBps, floor), lovelace: fee, sign: '−' })
  }
  lines.push({ label: 'Deposit refunded', lovelace: account.depositLovelace, sign: '+' })
  lines.push({ label: NETWORK, lovelace: nf, sign: '−' })
  return {
    lines,
    totalLabel: 'Arrives in your wallet',
    totalLovelace: nf === null ? null : nonNegative(r - fee + account.depositLovelace - nf),
    after: { label: 'Stays at your account address', lovelace: account.lovelace },
    feeLovelace: fee,
  }
}

export const maxDeposit = (walletLovelace: bigint) => nonNegative(walletLovelace - KEEP_IN_WALLET)

/** Whole ADA as text, for sentences: 2000000n -> "2" */
export const wholeAdaText = (lovelace: bigint) => (lovelace / LOVELACE_PER_ADA).toString()

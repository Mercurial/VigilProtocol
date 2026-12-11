import { describe, expect, it } from 'vitest'
import type { Account, Pool } from '../api/types'
import { DEPOSIT_LOVELACE, closeQuote, depositQuote, openQuote, reclaimQuote, withdrawQuote, type Quote } from './fees'

const pool: Pool = {
  id: 'pool', ticker: 'POOL', name: 'Pool', health: 'healthy',
  saturation: 0, margin: 0, fixedCost: 0n, pledge: 0n, history: [],
}
const account: Account = {
  status: 'open', address: 'account', group: { id: 'group', name: 'Group', rule: '', pools: [pool] }, pool,
  lovelace: 10_000_000n, stakedLovelace: 10_000_000n, rewardsLovelace: 8_000_000n,
  feeBps: 500, minFeeLovelace: 1_140_000n, depositLovelace: DEPOSIT_LOVELACE, operatorPaused: false,
  advice: { action: 'stay', epoch: 1, reason: '' }, currentEpoch: 1, rewardHistory: [],
}
const networkFee = 280_000n

function expectTotal(quote: Quote, label: string, expected: bigint) {
  expect(quote.totalLabel).toBe(label)
  expect(quote.totalLovelace).toBe(expected)
  expect(quote.totalLovelace).toBe(quote.lines.reduce((sum, line) => {
    if (line.lovelace === null) throw new Error('Test expected a built quote')
    return line.sign === '−' ? sum - line.lovelace : sum + line.lovelace
  }, 0n))
}

describe('receipt quotes', () => {
  it.each([
    [4_000_000n, 'Network fee, from your wallet', 3_720_000n, 6_000_000n],
    [10_000_000n, 'Network fee, from this withdrawal', 9_720_000n, 0n],
    [100_000n, 'Network fee, from your wallet', -180_000n, 9_900_000n],
  ])('quotes a withdrawal of %s lovelace as a net wallet change', (amount, feeLabel, net, remaining) => {
    const quote = reclaimQuote(account, amount, networkFee)
    expect(quote.lines).toEqual([
      { label: 'From your account', lovelace: amount, sign: '+' },
      { label: feeLabel, lovelace: networkFee, sign: '−' },
    ])
    expect(quote.after).toEqual({ label: 'Left in your account', lovelace: remaining })
    expectTotal(quote, 'Net to your wallet', net)
  })

  it('uses built rewards and fee, including a minimum fee and a negative net', () => {
    const minimum = withdrawQuote(account, networkFee, 1_140_000n, 1_000_000n)
    expect(minimum.lines[1]?.label).toBe('Vigil fee, ledger minimum')
    expectTotal(minimum, 'Net to your wallet', -420_000n)

    const percentage = withdrawQuote(account, networkFee, 2_500_000n, 50_000_000n)
    expect(percentage.lines[1]?.label).toBe('Vigil fee (5%)')
    expectTotal(percentage, 'Net to your wallet', 47_220_000n)
  })

  it('sums the rewards and deposit refund when closing, or only the refund with no rewards', () => {
    expectTotal(closeQuote(account, networkFee), 'Net to your wallet', 8_580_000n)
    const noRewards = closeQuote({ ...account, rewardsLovelace: 0n }, networkFee)
    expect(noRewards.lines.map((line) => line.label)).toEqual(['Deposit refunded', 'Network fee'])
    expectTotal(noRewards, 'Net to your wallet', 1_720_000n)
  })

  it('adds outgoing amounts for opening and depositing', () => {
    expectTotal(openQuote(networkFee), 'Leaves your wallet', DEPOSIT_LOVELACE + networkFee)
    expectTotal(depositQuote(account, 4_000_000n, networkFee), 'Leaves your wallet', 4_280_000n)
  })

  it('does not show a total while any amount is unknown', () => {
    for (const quote of [
      openQuote(null), depositQuote(account, null, networkFee), depositQuote(account, 1n, null),
      withdrawQuote(account, null), reclaimQuote(account, null, networkFee), reclaimQuote(account, 1n, null),
      closeQuote(account, null),
    ]) expect(quote.totalLovelace).toBeNull()
  })
})

# 0006: Tag each fee output with the account credential

## Status

Accepted (2026-12-10)

## Context

On Cardano, a single transaction can withdraw staking rewards from more than one
script account at the same time. Each account's `withdraw` handler runs
independently and checks `tx.outputs` for a payment to `treasury`. If the script
only checked that some output to `treasury` held at least `fee`, two accounts
withdrawing in the same transaction could both count the same single treasury
output and underpay the protocol (double satisfaction).

## Decision

In `on-chain/validators/account.ak`, whenever `fee > 0`, `withdraw` requires an
output in `tx.outputs` with `output.address == treasury`,
`lovelace_of(output.value) >= fee`, and
`output.datum == InlineDatum(reward_account)`. Off-chain `Account.buildFeeOutput`
in `off-chain/src/account.ts` attaches the account's script credential as an
inline datum on every `treasuryFee` output.

## Consequences

- **Buys:** Two accounts withdrawing in one transaction cannot share a single
  fee output, because each account looks for its own unique `reward_account`
  inline datum (covered by `success_two_accounts_cannot_share_single_fee_output`
  and `fail_withdraw_fee_wrong_account_tag` in `on-chain/validators/account.ak`).
- **Costs:** A batched withdrawal across N accounts must produce N separate
  treasury outputs, each subject to the ledger minimum output value, and the
  inline datum adds a few bytes to each fee output.
- **Rules out:** Merging fees from several accounts into one combined treasury
  output in a single transaction.

## Alternatives considered

- **Untagged treasury output:** Rejected because multiple accounts withdrawing
  together could satisfy all their fee checks with a single payment.
- **Datum hash instead of inline datum:** Rejected because inline datums are
  directly inspectable on the output without attaching a separate datum witness.

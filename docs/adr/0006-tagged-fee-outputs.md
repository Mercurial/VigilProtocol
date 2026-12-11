# 0006: Tag each fee output with the account credential

## Status

Accepted (2026-12-10)

## Context

One Cardano transaction can withdraw rewards from several script accounts at
once. Each account's `withdraw` handler runs on its own and looks through
`tx.outputs` for a payment to `treasury`. If it only checked that some treasury
output held at least `fee`, two accounts could both count the same output and
underpay the protocol (double satisfaction).

## Decision

Whenever `fee > 0`, `withdraw` requires an output with
`output.address == treasury`, `lovelace_of(output.value) >= fee` and
`output.datum == InlineDatum(reward_account)`. Off chain,
`Account.buildFeeOutput` puts the account's script credential as an inline
datum on every `treasuryFee` output.

## Consequences

Two accounts withdrawing in one transaction cannot share a fee output, because
each looks for its own `reward_account` datum. The tests
`success_two_accounts_cannot_share_single_fee_output` and
`fail_withdraw_fee_wrong_account_tag` cover this.

A batched withdrawal across N accounts needs N treasury outputs, each subject
to the ledger minimum, and the datum adds a few bytes to each. Fees from
several accounts cannot be merged into one treasury output in the same
transaction.

## Alternatives considered

- An untagged treasury output. Rejected: several accounts withdrawing together
  could satisfy all their fee checks with one payment.
- A datum hash instead of an inline datum. Rejected: an inline datum can be
  read directly from the output, with no separate datum witness.

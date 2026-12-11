# 0005: Withdrawal-only fee fixed per account

## Status

Accepted (2026-12-10)

## Context

The fee should line up the interests of delegators and the protocol. A fee per
re-delegation would reward the operator for moving accounts needlessly. A fee
at deposit time or on a schedule would take ADA before any rewards were earned.
A fee rate read from Settings would let the admin raise fees on users after
they joined. And Cardano requires roughly 1 ADA in every UTxO, which sets a
floor on any separate fee output.

## Decision

Delegation changes are free. The `account` validator charges a fee only in
`withdraw`, using a `fee_bps` parameter fixed when the account is opened
(default `500` bps, 5%). On chain the rate is clamped to `[0, 1_000]` bps (10%
at most) and the fee is rounded up: `(amount * rate + 9_999) / 10_000`.

A zero withdrawal owes `0` and needs no fee output. There is no dust waiver:
any positive withdrawal at a non-zero rate owes at least 1 lovelace, and the
off-chain `feeOutputLovelace` raises a positive fee below the ledger minimum
output to that minimum.

## Consequences

The operator gains nothing from churning delegations, users pay only when they
withdraw earned rewards, and a Settings change cannot raise an existing
account's fee.

Small withdrawals effectively cost about 1 ADA because of the minimum output
rule, so it pays to let rewards build up before withdrawing. Changing an
account's fee rate means opening a new account.

The protocol earns nothing from deposits or rebalances, and cannot raise fees
on existing accounts.

## Alternatives considered

- A deposit or subscription fee. Rejected: it charges users before they earn
  any rewards.
- A fee rate stored in Settings. Rejected: an admin update could raise fees on
  accounts opened under lower terms.
- A dust waiver for small withdrawals. Rejected: the ledger minimum output
  already makes tiny withdrawals uneconomical, and waiting costs nothing since
  rewards build up automatically.

# 0005: Withdrawal-only fee fixed per account

## Status

Accepted (2026-12-10)

## Context

Vigil needs a fee model that aligns incentives between delegators and the
protocol. Charging per re-delegation would give the operator an incentive to
churn accounts unnecessarily, while charging at deposit time or on a schedule
would take ADA before any rewards were earned. Reading a mutable fee rate from
Settings would allow the admin to raise fees on existing users after they joined.
Cardano also enforces a minimum output value of roughly 1 ADA on every UTxO,
which limits how small a separate fee output can be.

## Decision

Delegation changes carry no fee. The `account` validator
(`on-chain/validators/account.ak`) charges a fee only in `withdraw`, using a
`fee_bps` parameter fixed when the account is opened (default `500` bps / 5% in
`off-chain/src/account.ts`), clamped on-chain to `[0, 1_000]` bps (10% maximum),
and rounded up (`(amount * rate + 9_999) / 10_000`). A zero withdrawal owes `0`
and requires no fee output. There is no dust waiver: any positive withdrawal
at a non-zero rate owes at least 1 lovelace, and off-chain `feeOutputLovelace` raises positive fees
below the ledger minimum output to that minimum.

## Consequences

- **Buys:** Operators gain nothing from churning delegations, users pay only
  when withdrawing earned rewards, and existing accounts cannot have their fee
  rate raised by a Settings change.
- **Costs:** Small withdrawals effectively cost about 1 ADA because of Cardano's
  minimum output rule, so users are better off letting rewards compound before
  withdrawing. Changing the fee rate for an account requires opening a new
  account.
- **Rules out:** Protocol revenue from deposits, rebalances, or retroactive fee
  increases on existing accounts.

## Alternatives considered

- **Deposit or subscription fee:** Rejected because it charges users before
  they receive any staking rewards.
- **Fee rate stored in Settings:** Rejected because an admin update could raise
  fees on accounts that were opened under lower terms.
- **Dust waiver for small withdrawals:** Rejected because the ledger minimum
  output already makes tiny withdrawals uneconomical, and waiting costs nothing
  since rewards compound automatically.

# 0012: Rebalance policy and default thresholds

## Status

Accepted (2026-12-10)

## Context

The operator service (`off-chain/src/operator.ts`) decides whether to keep an
account on its current stake pool or move it to another pool in the account's
curated group. Moving too aggressively wastes operator transaction fees on
epoch-to-epoch return noise, while moving too slowly leaves delegators on
retiring, oversaturated, non-producing, or pledge-failing pools. The policy
needs concrete, overridable defaults and clear boundaries on what the first
version deliberately omits.

## Decision

Each operator pass reads Settings once (stopping early if paused or if the
wallet is not `config.operator`), fetches each group's pool metrics once from
`PoolSource`, checks an admission rule per account, and runs pure
`decideRebalance` (`off-chain/src/optimizer.ts`) for admitted accounts with
these defaults (each overridable via CLI flags):

- **Admission rule (`admission`):** an account is served only if its `treasury`
  matches the operator's treasury (`--treasury` or `VIGIL_TREASURY`, required by
  the CLI), its `feeBps` is at least `minFeeBps` (default `500` bps), and its
  on-chain `controlledStake` is at least `minStakeLovelace` (default `100` ADA).
  Failing accounts are reported as skipped (`other treasury`, `fee below
  minimum`, or `stake below minimum`) with no decision and no transaction. This
  stops strangers from announcing zero-fee, other-treasury, or dust accounts to
  free-ride on or drain operator transaction fees.
- `maxSaturation = 0.9` — pools at or above 90% saturation are ineligible.
- `liveEpochs = 2` — a pool must have produced at least 1 block in each of the
  last 2 completed epochs.
- `recentEpochs = 5` — eligible pools are ranked by mean annualised
  `delegatorReturn` across the last 5 completed epochs (pool margin and fixed
  cost are already inside `delegatorReturn`).
- `minImprovement = 0.05` — an eligible current pool is replaced only when the
  best eligible pool beats its mean return by more than 5% relative.
- `cooldownEpochs = 3` — a `better_return` move is allowed only if the account
  has not been moved in the last 3 epochs (`currentEpoch - lastMoveEpoch >= 3`).
  The operator reads each account's last move epoch from the `epoch` field of
  its own label `84445` `rebalance` metadata (ignoring future-dated entries
  above `currentEpoch`), avoiding provider-specific delegation-history queries.

An account moves immediately — never delayed by the cool-down — if it is
undelegated, delegated outside its group, or its current pool fails an
eligibility check (checked in order: `retired`, `retiring`, `invalid_metrics`,
`saturated`, `pledge_not_met`, `no_blocks`). Pools with non-finite metrics
(`NaN` or infinite values) are never eligible and never chosen. Pool ids are
normalised to canonical bech32 inside `decideRebalance`, and the operator refuses
to submit a move whose target equals the current pool. Otherwise the account
moves only on `better_return` once past `cooldownEpochs`, and stays when
`healthy`, in `cooldown`, or when `no_eligible_pool` exists.

Deliberately not implemented yet:

- No per-epoch move budget: enforcing a move budget per account would have to
  trust unauthenticated label `84445` rebalance records, which would let any
  third party freeze a victim's account out of rebalancing for an epoch with one
  cheap forged metadata transaction. So one drain stays open: an admitted
  account whose owner keeps delegating it out of its group makes the operator
  pay for one transaction per pass, at about the same cost to the owner each
  time. A counter kept by the operator itself would bound it.
- No account-size-aware saturation check (moving a very large account could push
  the target pool past `maxSaturation`).
- One transaction per moved account (multi-account batching is the next step).
- Metadata cool-down entries are unauthenticated (a third party could forge a
  current-epoch `rebalance` entry to delay `better_return` moves, though hard
  moves are unaffected and future-dated entries are ignored).

## Consequences

- **Buys:** Deterministic, testable decisions grounded in live pool data, low
  churn on healthy pools (combining the 5% relative threshold with a 3-epoch
  cool-down against block-luck thrashing), and isolation so one failing account
  cannot halt a pass.
- **Costs:** Sequential single-account transactions pay one base fee per moved
  account, very large accounts are not yet checked against pool headroom, and
  reading cool-down history from unauthenticated metadata relies on the soft
  nature of `better_return` moves.
- **Rules out:** Comparing pools on declared margin/fixed cost alone when recent
  `delegatorReturn` already captures actual net delegator payout.

## Alternatives considered

- **Move on any strictly higher return (`minImprovement = 0`):** Rejected
  because random block-luck variance between epochs would cause constant churn
  and wasted operator fees.
- **Score pools from static margin and fixed cost formulas:** Rejected because
  real delegator yield also depends on block performance and saturation, which
  recent `delegatorReturn` reflects directly.

# 0012: Rebalance policy and default thresholds

## Status

Accepted (2026-12-10)

## Context

The operator decides, for each account, whether to stay on the current pool or
move within the account's group. Moving too eagerly wastes operator fees on
epoch-to-epoch noise in returns. Moving too slowly leaves delegators on pools
that are retiring, oversaturated, not making blocks or not meeting their
pledge.

## Decision

Each operator pass reads Settings once to decide, and stops early if it is
paused or the wallet is not `config.operator`; each move it submits fetches the
Settings UTxO again as its reference input. It fetches each group's pool metrics once,
checks every account against an admission rule, and runs the pure
`decideRebalance` function for the accounts it admits. Every default below can
be overridden with a CLI flag.

An account is admitted only if its `treasury` matches the operator's treasury
(`--treasury` or `VIGIL_TREASURY`, required by the CLI), its `feeBps` is at
least `minFeeBps` (default `500` bps) and its on-chain `controlledStake` is at
least `minStakeLovelace` (default `100` ADA). Other accounts are reported as
skipped (`other treasury`, `fee below minimum` or `stake below minimum`), with
no decision and no transaction. This stops strangers from announcing zero-fee,
other-treasury or dust accounts to ride on or drain the operator's fees.

| Default | Meaning |
| --- | --- |
| `maxSaturation = 0.9` | Pools at or above 90% saturation are ineligible. |
| `liveEpochs = 2` | A pool must have made at least 1 block in each of the last 2 completed epochs. |
| `recentEpochs = 5` | Eligible pools are ranked by mean annualised `delegatorReturn` over the last 5 completed epochs. Pool margin and fixed cost are already inside `delegatorReturn`. |
| `minImprovement = 0.05` | An eligible current pool is replaced only when the best eligible pool beats its mean return by more than 5% relative. If the current mean return is zero or below, any higher return qualifies. |
| `cooldownEpochs = 3` | A `better_return` move is allowed only if the account has not moved in the last 3 epochs (`currentEpoch - lastMoveEpoch >= 3`). |

The operator reads an account's last move epoch from the `epoch` field of its
own label `84445` `rebalance` metadata, ignoring entries dated after
`currentEpoch`. That avoids provider-specific queries for delegation history.

An account moves at once, whatever the cool-down, if it is undelegated,
delegated outside its group, or its current pool fails an eligibility check.
The checks run in this order: `retired`, `retiring`, `invalid_metrics`,
`saturated`, `pledge_not_met`, `no_blocks`. Pools with non-finite metrics
(`NaN` or infinite values) are never eligible and never chosen. Pool ids are
normalised to canonical bech32 inside `decideRebalance`, and the operator
refuses to submit a move to the pool the account is already on. Otherwise the
account moves only on `better_return` once past `cooldownEpochs`, and stays put
when `healthy`, in `cooldown`, or when the result is `no_eligible_pool`.

Not implemented yet:

- A per-epoch move budget. Enforcing one per account would mean trusting
  unauthenticated label `84445` rebalance records, so any third party could
  freeze a victim's account out of rebalancing for an epoch with one cheap
  forged metadata transaction. One drain therefore stays open: an admitted
  account whose owner keeps delegating it out of its group makes the operator
  pay for one transaction per pass, at about the same cost to the owner each
  time. A counter kept by the operator itself would bound it.
- A saturation check that knows the account's size. Moving a very large account
  could push the target pool past `maxSaturation`.
- Batching. Each moved account gets its own transaction; batching several
  accounts is the next step.
- Authenticated cool-down entries. A third party could forge a current-epoch
  `rebalance` entry to delay `better_return` moves. Hard moves are not affected,
  and future-dated entries are ignored.

## Consequences

Decisions are deterministic, testable and based on live pool data. The 5%
threshold and the 3-epoch cool-down together keep healthy pools from churning
on block luck, and one failing account cannot halt a pass.

The operator pays a separate network fee for each moved account. Very large
accounts are not yet checked against pool headroom, and reading the cool-down
from unauthenticated metadata is safe only because `better_return` moves are
soft.

Pools are not compared on declared margin and fixed cost alone, since recent
`delegatorReturn` already captures what delegators were actually paid.

## Alternatives considered

- Move on any strictly higher return (`minImprovement = 0`). Rejected: block
  luck varies from epoch to epoch and would cause constant churn and wasted
  fees.
- Score pools from static margin and fixed-cost formulas. Rejected: real
  delegator yield also depends on block production and saturation, which recent
  `delegatorReturn` reflects directly.

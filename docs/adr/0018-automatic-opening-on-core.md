# 0018: New web accounts open automatically on the Core list

## Status

Proposed (2026-12-11)

## Context

The web app asked a new holder to pick a pool group, by clicking **Open
account** on one, and then preferred the pool the wallet already delegated to
if it was eligible in that group, falling back to the highest-return eligible
pool. Most holders have no good basis for choosing a group, and that choice is
the kind of decision Vigil exists to take off their hands. The wallet's current
pool is no better a starting point: it is the earlier decision Vigil is meant to
revisit, and it may be in no Vigil group at all.

## Decision

New accounts opened in the web app are Automatic by default. Automatic means
Vigil's default group, `core`. If Settings has no `core`, the app uses the only
group, shown by its name rather than as Automatic, or, with several groups,
requires the holder to choose one. The app gives no preference to the wallet's current pool and has no manual pool
picker. The account starts on the eligible pool with the best estimated return
in that group, using the operator's eligibility checks and ranking pools by
estimated return. It does not draw on the union of all groups or on every
Cardano pool.

When Settings has more than one group, the holder may open **Choose a pool
group** before signing and pick another named group, which need not be a subset
of `core`. If no pool in the selected group is eligible, the app does not open
the account. On the local devnet the app checks the reviewed pool's
eligibility again immediately before signing, and sends nothing if the pool is
no longer eligible.

After opening, the group identifier cannot change in place: it is a validator
parameter and part of the account's address. The pools listed under it can
still change when the admin changes Settings. Moving to a different group means
closing the account, withdrawing the ADA left at its address, then opening and
funding a new one, each a separate transaction the owner reviews. There is no
one-click switch.

The operator policy is unchanged: the same eligibility checks, improvement
threshold and cool-down. Existing accounts, their addresses and their move rules
are not changed. The CLI keeps `open <group> <pool>` for operators and
developers who want to choose both.

## Consequences

Opening an account takes no pool decision. The starting pool is an estimate
from indexer data and can be wrong, exactly as the operator's later moves can;
nothing guarantees returns.

Accounts opened around the same time start on the same pool, until saturation
or returns change the ranking.

Changing group costs the holder several transactions and network fees, and the
account's stake registration deposit is refunded on close and paid again on
the next open.

## Alternatives considered

- Keep preferring the wallet's current pool. Rejected: it carries forward the
  choice Vigil is meant to revisit, and the pool may be in no group.
- Keep a manual pool or group picker as the default. Rejected: it asks holders
  for a decision most cannot make well.
- Rank across all groups or all Cardano pools. Rejected: the operator can only
  move an account within its own group, so the starting pool must come from
  the group the account is bound to, and only curated groups are reviewed.
- Let an existing account switch groups in place. Not possible: a different
  group is a different script hash and address.

# 0002: Owner actions never depend on Settings

## Status

Accepted (2026-12-10)

## Context

Vigil accounts consult a shared Settings UTxO to learn the active operator,
curated pool groups, and pause flag. Shared protocol state can be paused during
an incident, misconfigured, or permanently destroyed if the Settings NFT is
burned. If an account checked Settings before allowing the owner to act, any
problem with Settings could lock the owner out of their own stake credential or
staking rewards. Non-custodial staking requires an unconditional exit path.

## Decision

In `on-chain/validators/account.ak`, the owner branch of `publish`, the entire
`withdraw` handler, and the `spend` rescue handler check only
`is_authorized(owner, ...)` (plus the withdrawal fee rule in `withdraw`) and
never read the Settings reference input. Only the operator branch of `publish`
reads Settings via `vigil/settings.read`.

## Consequences

- **Buys:** A paused, missing, or closed Settings UTxO can never stop an owner
  from re-delegating, changing vote delegation, withdrawing rewards, closing the
  account, or reclaiming ADA.
- **Costs:** Owner actions cannot be paused or governed centrally, by design.
- **Rules out:** Protocol-wide emergency freezes on owner withdrawals or
  deregistrations, and dynamic Settings-driven changes to existing accounts'
  owner rules.

## Alternatives considered

- **Gate all script paths on Settings (including pause):** Rejected because a
  pause or a burned Settings NFT would trap owners' staking rewards and stake
  deposits.

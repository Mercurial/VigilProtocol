# 0002: Owner actions never depend on Settings

## Status

Accepted (2026-12-10)

## Context

Vigil accounts read a shared Settings UTxO to learn the active operator, the
curated pool groups and the pause flag. Shared state can be paused during an
incident, misconfigured, or destroyed for good if the Settings NFT is burned.
If an account checked Settings before letting its owner act, any of these
problems could lock owners out of their own stake and rewards. Non-custodial
staking needs an exit that always works.

## Decision

The owner's paths never read Settings. That covers the owner branch of
`publish`, the whole `withdraw` handler and the `spend` rescue handler: they
check only that the owner authorised the transaction (and, in `withdraw`, the
fee rule). Only the operator branch of `publish` reads Settings.

## Consequences

A paused, missing or closed Settings UTxO can never stop an owner from
re-delegating, changing the vote delegation, withdrawing rewards, closing the
account or reclaiming ADA.

By design, owner actions cannot be paused or governed centrally. There is no
protocol-wide emergency freeze on withdrawals or deregistration, and Settings
cannot change the owner rules of existing accounts.

## Alternatives considered

- Gate every script path on Settings, including the pause. Rejected: a pause or
  a burned Settings NFT would trap owners' rewards and stake deposits.

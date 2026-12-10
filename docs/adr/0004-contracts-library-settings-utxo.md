# 0004: Curated pool groups and pause flag in ContractsLibrary Settings

## Status

Accepted (2026-12-10)

## Context

The operator credential, pause flag, and curated pool groups must change over
time as pools retire, launch, or degrade, and as operations need to pause or
rotate keys. Putting those values directly in each user's `account` script
parameters would freeze them forever. Writing and verifying a bespoke
on-chain settings validator with time-delayed updates adds code to audit and
maintain. Users also need advance notice before group or operator changes take
effect so they can exit if they disagree.

## Decision

Vigil stores `VigilSettings { config: Config { operator, paused, groups } }` in
`SettingsDatum.current` of a ContractsLibrary `settings_typed` UTxO, identified
by the fixed `(settings_policy, settings_token_name)` parameters of each
`account` script and read by `vigil/settings.read`, which checks both
`has_nft_strict` and `payment_credential == Script(settings_policy)`. Changes
go through ContractsLibrary's two-step `propose` and `apply` flow with an
explicitly configured delay (`applyDelay` plus proposal validity window), driven
off-chain through `@contracts-library/meshjs` (`off-chain/src/settings.ts`).

## Consequences

- **Buys:** Reuses an existing shared Settings validator and off-chain builders,
  makes every update visible on chain as a proposal before it applies, and lets
  all accounts read one reference UTxO without spending it. The notice owners
  get is the `applyDelay` passed at launch (`settings-init --delay <ms>`,
  required; at least one epoch on mainnet) plus what is left of the proposal's
  validity window, which the proposer chooses (60 s in Vigil's builder).
- **Costs:** Depends on pre-release, unaudited ContractsLibrary packages, wraps
  `Config` in single-field `VigilSettings` to satisfy `settings_typed`'s
  `Constr(0, [_])` predicate, and ties off-chain Settings transactions to MeshJS.
  Because `settings_typed` is precompiled inside `@contracts-library/meshjs`, it
  is not part of `blueprint/plutus.json`. Pausing and operator rotation are
  Settings updates too, so neither is instantaneous: both wait for `applyDelay`
  plus the proposal window.
- **Rules out:** Per-user custom pool whitelists on-chain and an instant
  reversible emergency pause. Closing Settings needs no proposal and no delay,
  and is permanent for existing accounts.

## Alternatives considered

- **Custom on-chain Settings validator:** Rejected to avoid writing and
  maintaining a separate state-machine validator when ContractsLibrary already
  provides one.
- **Per-user pool lists stored on chain:** Deferred to a later version; curated
  groups keep the initial protocol smaller and let one reference UTxO serve
  every account.

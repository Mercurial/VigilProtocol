# 0004: Curated pool groups and pause flag in ContractsLibrary Settings

## Status

Accepted (2026-12-10)

## Context

The operator, the pause flag and the curated pool groups have to change over
time: pools retire, launch or degrade, and operations may need to pause or
rotate keys. Putting these values in each `account` script's parameters would
freeze them forever. Writing a bespoke settings validator with delayed updates
means more code to audit and maintain. Users also need notice before a group or
operator change applies, so they can leave if they disagree.

## Decision

Vigil keeps `VigilSettings { config: Config { operator, paused, groups } }` in
`SettingsDatum.current` of a ContractsLibrary `settings_typed` UTxO. Each
`account` script finds it through its fixed
`(settings_policy, settings_token_name)` parameters. `vigil/settings.read`
checks both `has_nft_strict` and `payment_credential == Script(settings_policy)`.

Changes go through ContractsLibrary's two-step `propose` and `apply` flow with
an explicit delay (`applyDelay` plus the proposal validity window). The
off-chain side uses `@contracts-library/meshjs`.

## Consequences

Vigil reuses an existing Settings validator and its off-chain builders. Every
update is visible on chain as a proposal before it applies, and all accounts
read one reference UTxO without spending it. Owners get notice equal to the
`applyDelay` set at launch (`settings-init --delay <ms>`, required; at least
one epoch on mainnet) plus what is left of the proposal's validity window,
which the proposer chooses (60 s in Vigil's builder).

The costs:

- Vigil depends on pre-release, unaudited ContractsLibrary packages.
- `Config` is wrapped in the single-field `VigilSettings` to satisfy
  `settings_typed`'s `Constr(0, [_])` predicate.
- Off-chain Settings transactions are tied to MeshJS.
- `settings_typed` is precompiled inside `@contracts-library/meshjs`, so it is
  not part of `blueprint/plutus.json`.
- Pausing and rotating the operator are Settings updates too, so neither is
  instant: both wait for `applyDelay` plus the proposal window.

There are no per-user pool whitelists on chain and no instant, reversible
emergency pause. Closing Settings needs no proposal and no delay, and is
permanent for existing accounts.

## Alternatives considered

- A custom on-chain Settings validator. Rejected: ContractsLibrary already
  provides one, so there is no need to write and maintain another state
  machine.
- Per-user pool lists stored on chain. Deferred to a later version: curated
  groups keep the first protocol smaller and let one reference UTxO serve every
  account.

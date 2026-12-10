# 0009: Single team key for Settings first, then multisig and DAO

## Status

Accepted (2026-12-10)

## Context

Someone must administer the ContractsLibrary Settings UTxO to maintain curated
pool groups, rotate the operator credential, and toggle the pause flag during an
incident. Building full multisig or DAO governance before the core staking
protocol is deployed and tested adds complexity and slows iteration. At the same
time, users need a plain statement of who controls Settings today and what the
blast radius of that key is.

## Decision

Today, Settings administration is controlled by a single team payment key:
`launchSettings` and `settingsParams` in `off-chain/src/settings.ts` set both
`proposeAuth` and `applyAuth` to the deploying wallet's payment key hash
(`authKeyHash`). Control is planned to move from a single team key to a
multisig and then to a DAO.

Today that single key can:

- Propose and apply changes to `operator`, `paused`, and `groups` after the
  configured `applyDelay` and proposal validity window, or close Settings.

Today that single key cannot:

- Spend or move any user's ADA, withdraw or redirect any user's rewards, raise
  `fee_bps` or change `treasury` on an existing account, or block an owner from
  withdrawing, re-delegating, or closing their account.

## Consequences

- **Buys:** Simple, fast operational setup while the protocol is brought up,
  with strict on-chain bounds on what the admin key can affect.
- **Costs:** Single point of failure for Settings updates today. If the admin
  key is stolen, after `applyDelay` plus the proposal window the thief can
  appoint their own operator, replace every group with a hostile pool (for
  example 100% margin), and move every account to it — redirecting all future
  staking rewards until each owner closes their account and reclaims their ADA.
  Owners cannot stay registered and opt out (the hostile operator can move them
  back in the next block), and delegation changes take about two epochs to
  settle. With a single shared key, overwriting the thief's proposal is an
  indefinite race; the real admin's only decisive move is to close Settings
  immediately, which permanently ends automatic re-delegation for existing
  accounts with no funds lost. Moreover, pausing and replacing the operator are
  both Settings updates and wait for `applyDelay`, so a longer delay protects
  owners against a stolen admin key while lengthening the life of a stolen
  operator key; the bound on operator damage is therefore the quality of the
  curated group list, not the pause flag. Because `proposeAuth` and `applyAuth`
  are fixed parameters of ContractsLibrary's `settings_typed` validator, and
  every account is parameterised by the Settings instance it reads, moving from
  a key to a multisig or DAO means deploying a new Settings instance and every
  owner opening a new account at a new address (unless a script credential is
  used from launch). Mainnet therefore requires a multisig or script admin and
  an `applyDelay` of at least one epoch (`432,000,000` ms).
- **Rules out:** Decentralised Settings governance in the current version.

## Alternatives considered

- **DAO governance from day one:** Rejected because it adds governance
  contracts, token mechanics, and audit scope before the staking protocol is
  proven.
- **Immutable settings baked into every account:** Rejected because pools
  retire and operator keys must be rotatable.

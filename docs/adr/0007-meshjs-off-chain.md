# 0007: Off-chain library and CLI built on MeshJS

## Status

Accepted (2026-12-10)

## Context

Vigil needs a TypeScript off-chain library (`vigil-off-chain`) and CLI that
build the account's staking transactions and drive ContractsLibrary's Settings
lifecycle. The project was generated with `cardano-init`, which accepts only
MeshJS as the off-chain tool when `--contracts-library` is on. ContractsLibrary
publishes its precompiled Settings validator and transaction builders
(`launchParts`, `proposeParts`, `applyParts`) only for MeshJS, in
`@contracts-library/meshjs`.

## Decision

The off-chain code uses `@meshsdk/core` (`2.0.1`) with
`@contracts-library/meshjs` (`0.2.0`), through Mesh's `TxBuilder`,
`MeshWallet`, `YaciProvider` (local devnets) and `BlockfrostProvider` (Demeter
endpoints).

## Consequences

Vigil works directly with `cardano-init` and `@contracts-library/meshjs`
without reimplementing the Settings validator or its builders.

`YaciProvider` sets no HTTP timeout, so the off-chain code adds per-attempt
timeouts and retries to `waitForTx` and `waitUntil`, and the integration test
wraps its other devnet queries in a `step`/`poll` helper (see
[FRICTION](../FRICTION.md) entry 13). Because `MeshWallet` caches UTxOs, the
wallet and the contracts must share one provider instance.

No other off-chain SDK can be used while Settings transactions depend on
`@contracts-library/meshjs`.

## Alternatives considered

- Lucid Evolution. All six staking flows passed against the compiled `account`
  validator in its emulator. It was the better of the two alternatives (Conway
  certificates, reward simulation, Koios support) and remains the candidate if
  the ContractsLibrary MeshJS constraint goes away.
- Blaze. All six staking flows also passed in its emulator. It ranked behind
  Lucid Evolution and is blocked by the same MeshJS requirement.

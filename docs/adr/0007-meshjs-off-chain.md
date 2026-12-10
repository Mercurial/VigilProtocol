# 0007: Off-chain library and CLI built on MeshJS

## Status

Accepted (2026-12-10)

## Context

Vigil needs a TypeScript off-chain library (`vigil-off-chain`) and CLI that
build account staking transactions and drive ContractsLibrary's Settings
lifecycle. The project is generated with `cardano-init`, which accepts only
MeshJS as the off-chain tool when `--contracts-library` is enabled.
ContractsLibrary's precompiled Settings validator and transaction builders
(`launchParts`, `proposeParts`, `applyParts`) are published only for MeshJS in
`@contracts-library/meshjs`.

## Decision

The `off-chain/` component uses `@meshsdk/core` (`2.0.1`) together with
`@contracts-library/meshjs` (`0.2.0`), wired through Mesh's `TxBuilder`,
`MeshWallet`, `YaciProvider` (for local devnets), and `BlockfrostProvider` (for
Demeter endpoints).

## Consequences

- **Buys:** Direct compatibility with `cardano-init` and
  `@contracts-library/meshjs` without reimplementing the Settings validator or
  its transaction builders.
- **Costs:** `YaciProvider` sets no HTTP request timeout, so `off-chain/src/node.ts`
  adds per-attempt timeouts and retries to `waitForTx` and `waitUntil`, and
  `off-chain/src/account.integration.test.ts` wraps its remaining devnet queries
  in a `step`/`poll` helper (see `docs/FRICTION.md` entry 13). `MeshWallet` UTxO
  caching also requires sharing one provider instance between wallet and
  contracts (`off-chain/src/node.ts`).
- **Rules out:** Using a different off-chain SDK while depending on
  `@contracts-library/meshjs` for Settings transactions.

## Alternatives considered

- **Lucid Evolution:** Tried against the compiled `account` validator in its
  emulator, where all six staking flows passed; it was the better fit of the
  two alternatives (Conway certificates, reward simulation, Koios support) and
  remains the candidate if the ContractsLibrary MeshJS constraint goes away.
- **Blaze:** Tried against the compiled `account` validator in its emulator,
  where all six staking flows passed; rejected behind Lucid Evolution and
  blocked by the `cardano-init` and ContractsLibrary MeshJS requirement.

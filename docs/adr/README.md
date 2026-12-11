# Architecture Decision Records

Each record states one design decision, why it was made, and what it costs.

| Number | Title | Status |
| --- | --- | --- |
| [0001](0001-per-user-staking-script.md) | One staking script per user as the address stake part | Accepted (2026-12-10) |
| [0002](0002-owner-independence-from-settings.md) | Owner actions never depend on Settings | Accepted (2026-12-10) |
| [0003](0003-operator-redelegation-only.md) | Operator limited to in-group stake re-delegation | Accepted (2026-12-10) |
| [0004](0004-contracts-library-settings-utxo.md) | Curated pool groups and pause flag in ContractsLibrary Settings | Accepted (2026-12-10) |
| [0005](0005-withdrawal-only-fixed-fee.md) | Withdrawal-only fee fixed per account | Accepted (2026-12-10) |
| [0006](0006-tagged-fee-outputs.md) | Tag each fee output with the account credential | Accepted (2026-12-10) |
| [0007](0007-meshjs-off-chain.md) | Off-chain library and CLI built on MeshJS | Accepted (2026-12-10) |
| [0008](0008-devnet-testing-strategy.md) | Full lifecycle tests on a one-minute-epoch devnet | Accepted (2026-12-10) |
| [0009](0009-settings-admin-progression.md) | Single team key for Settings first, then multisig and DAO | Accepted (2026-12-10) |
| [0010](0010-all-rights-reserved-source.md) | Public source with all rights reserved | Accepted (2026-12-10) |
| [0011](0011-account-discovery-by-metadata.md) | Discover accounts and record moves by transaction metadata | Accepted (2026-12-10) |
| [0012](0012-rebalance-policy.md) | Rebalance policy and default thresholds | Accepted (2026-12-10) |
| [0013](0013-sign-reviewed-transaction-only.md) | The web app signs the transaction it showed, or nothing | Accepted (2026-12-10) |
| [0014](0014-post-sign-three-outcomes.md) | After signing, a transaction is submitted, rejected or unknown | Accepted (2026-12-10) |
| [0015](0015-web-app-chain-providers.md) | Chain providers for the web app | Accepted (2026-12-10; updated 2026-12-11) |
| [0016](0016-ci-browser-harness-and-mutation-bar.md) | CI on x86-64, browser E2E testing, and mutation-checked tests | Accepted (2026-12-10; updated 2026-12-11) |
| [0017](0017-local-devnet-is-the-main-flow.md) | Local multi-pool devnet is the main flow | Accepted (2026-12-11; amended 2026-12-11) |
| [0018](0018-automatic-opening-on-core.md) | New web accounts open automatically on the Core list | Proposed (2026-12-11) |

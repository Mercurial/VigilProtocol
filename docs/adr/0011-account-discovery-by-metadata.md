# 0011: Discover accounts and record moves by transaction metadata

## Status

Accepted (2026-12-10)

## Context

An operator service must find every active Vigil account — including accounts
opened from a web app or another client that never registered with the operator.
Because each account's stake script hash is derived from its parameters
(`owner`, `settings_policy`, `settings_token_name`, `group`, `fee_bps`,
`treasury`), knowing the Settings deployment alone is not enough to reconstruct
accounts from the ledger. At the same time, a web app needs a public record of
when and why the operator re-delegated an account.

## Decision

`Account.open` and operator `Account.rebalance` transactions attach auxiliary
metadata under label `84445` (version `1`), defined in `off-chain/src/metadata.ts`
and documented in `spec/vigil.md`:

- `open` announcements record `owner_kind`, `owner_hash` (28 bytes), `group`,
  `treasury` (29- or 57-byte CIP-19 address bytes), and `fee_bps`, keeping every
  string and byte string within Cardano's 64-byte metadata limit.
- `rebalance` records include `account` (28-byte script hash), optional `from`
  pool, `to` pool, and the structured `reason` code with integer basis-point or
  lovelace values.
- `discoverAccounts` (`off-chain/src/discovery.ts`) queries label `84445`
  through the active indexer (Blockfrost, Koios, or Yaci Store), strictly
  validates each entry, rebuilds the account for the active Settings deployment,
  deduplicates by script hash, and keeps only accounts whose derived stake
  credential is currently registered on chain. Malformed or unregistered entries
  are ignored silently.

## Consequences

- **Buys:** Permissionless on-chain discovery for any operator or frontend with
  no central database, zero locked ADA cost for the user, and a public
  per-account rebalance audit trail under one label.
- **Costs:** Metadata is unauthenticated, so discovery must verify on-chain
  registration for every candidate and tolerate spam under label `84445`. Indexers
  differ in how they serve label queries (Blockfrost `/metadata/txs/labels/{label}`,
  Koios `/tx_by_metalabel` + `/tx_metadata`, Yaci Store `/txs/metadata/labels/{label}`),
  and `--accounts <file>` remains available as an explicit fallback.
- **Known limit:** every pass reads the whole label history, and one read covers
  at most 100 pages (10,000 entries on Blockfrost and Yaci Store, 100,000 on
  Koios). Filling those 10,000 entries takes about 10,000 fee-paying
  transactions — roughly 1,700 ADA at ~0.17 ADA per minimal transaction (an
  estimate from the fee formula, not measured). Once full, the read fails and
  every operator pass stops for every user until discovery is updated to read
  incrementally (only what is new since the last pass); `--accounts <file>` does
  not lift the limit because the cool-down reads the same label history. Nobody
  loses ADA or rewards already earned: existing accounts stay on their current
  pools, whatever becomes of those pools.
- **Rules out:** Discovering accounts that were opened without attaching the
  label `84445` announcement unless supplied explicitly.

## Alternatives considered

- **Off-chain registry kept by the operator:** Rejected because a web app or
  independent operator could not reach the account list without a central backend.
- **Registration UTxO at a known address:** Rejected because it costs every user
  a locked minimum-ADA output (about 1 ADA) just to be discoverable.

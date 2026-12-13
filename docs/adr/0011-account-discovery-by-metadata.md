# 0011: Discover accounts and record moves by transaction metadata

## Status

Accepted (2026-12-10)

## Context

The operator service must find every active Vigil account, including accounts
opened from the web app or another client that never told the operator about
them. Each account's stake script hash depends on its parameters (`owner`,
`settings_policy`, `settings_token_name`, `group`, `fee_bps`, `treasury`), so
knowing the Settings deployment is not enough to find accounts on the ledger.
The web app also needs a public record of when and why the operator moved an
account.

## Decision

`open` and operator `rebalance` transactions carry metadata under label `84445`
(version `1`), described field by field in section 16 of the
[spec](../../spec/vigil.pdf), Transaction metadata (label `84445`). An `open`
announcement holds what is needed to rebuild the account (owner, group,
treasury and fee); a `rebalance` record holds the account, the pools it moved
from and to, and a structured reason code. Every string and byte string stays
within Cardano's 64-byte metadata limit.

`discoverAccounts` queries label `84445` through the active indexer
(Blockfrost, Koios or Yaci Store) and validates each entry strictly. It
rebuilds the account for the active Settings deployment, removes duplicates by
script hash, and keeps only accounts whose stake credential is registered on
chain right now. Malformed or unregistered entries are silently ignored.

## Consequences

Any operator or frontend can discover accounts without a central database, at
no locked-ADA cost to the user, and every account's moves form a public audit
trail under one label.

Metadata is unauthenticated, so discovery has to check on-chain registration
for every candidate and put up with spam under the label. Indexers serve label
queries differently (Blockfrost `/metadata/txs/labels/{label}`, Koios
`/tx_by_metalabel` + `/tx_metadata`, Yaci Store `/txs/metadata/labels/{label}`).
`--accounts <file>` remains as an explicit fallback.

There is a known limit. Every pass reads the whole label history, and one read
covers at most 100 pages: 10,000 entries on Blockfrost and Yaci Store, 100,000
on Koios. Filling 10,000 entries takes about 10,000 fee-paying transactions,
roughly 1,700 ADA at ~0.17 ADA per minimal transaction (an estimate from the
fee formula, not measured). Once the history is that long, the read fails and
operator passes stop for every user until discovery reads incrementally, taking
only what is new since the last pass. `--accounts <file>` does not help,
because the cool-down reads the same history. Nobody loses ADA or rewards
already earned: existing accounts stay on their current pools, whatever becomes
of those pools.

Accounts opened without the label `84445` announcement are not discovered
unless supplied explicitly.

## Alternatives considered

- An off-chain registry kept by the operator. Rejected: the web app or an
  independent operator could not reach the list without a central backend.
- A registration UTxO at a known address. Rejected: every user would lock a
  minimum-ADA output (about 1 ADA) just to be discoverable.

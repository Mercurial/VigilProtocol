# 0013: The web app signs the transaction it showed, or nothing

## Status

Accepted (2026-12-10)

## Context

The first web app built one transaction to show its fees and a second one when
the user clicked Confirm, and handed the second to the wallet (#13). The next
version signed the transaction built for review, but quietly built a new one
whenever that one was missing or out of date (#17). A reviewer measured what
this allowed, using the live API against a fake chain: with rewards changing
from 8 to 50 ADA between review and action, the reviewed transaction withdrew 8
ADA and the signed one 50. The same fallback let an action sign a different
amount than the one reviewed when its options changed or an earlier build was
still in flight.

## Decision

The live API signs only the transaction that `buildTx` built for the review
step, or refuses to sign at all.

`buildTx` clears any earlier prepared build and bumps a sequence counter, so a
late result cannot overwrite a newer build. It stores the transaction with its
`preparedKey` (the action and its options: group or pool, deposit amount, or
reclaim amount or `'all'`) and the current account cache generation
(`genFor('acct:')`).

Every action (`open`, `deposit`, `withdraw`, `reclaim`, `close`) calls
`requirePrepared`. If there is no prepared build for that exact key and cache
generation, it throws a typed `REVIEW_EXPIRED` error and sends nothing to the
wallet. A build is cleared once used.

In the transaction dialog, `isDialogConfirmReady` enables Confirm only when the
finished build matches the current `dialogReqKey` and nothing is being built,
refreshed, signed or confirmed. On `REVIEW_EXPIRED` the dialog refreshes the
account, rebuilds, shows the new amounts and asks for a new click.

## Consequences

The bytes passed to `signTx` match the fees, amounts and outputs on screen, and
each action builds its transaction once instead of twice.

If rewards or the account change while the dialog is open, the user is told the
figures were out of date and clicks Confirm again once the new build arrives.

`frontend/src/api/live.test.ts` checks the signed CBOR's outputs, certificates
and parameters against the reviewed build, and checks the refusals for
mismatched keys, cache invalidation and stale builds.
`frontend/src/dialogs.test.tsx` tests the Confirm guard in a mounted DOM.

## Left out

- The wallet extension's own transaction summary stays the user's independent
  check on what `signTx` signs. Vigil does not control it.
- No wallet extension (Lace, Eternl, Typhon) has been tried yet. Signing the
  reviewed transaction was checked with a mnemonic key wallet on the devnet and
  with a CIP-30 test wallet injected into a browser on preprod. The refusals are
  checked only in the unit and DOM tests.

# 0013: The web app signs the transaction it showed, or nothing

## Status

Accepted (2026-12-10)

## Context

The first version of the web app built a transaction in `buildTx` to display
fees, then built a second transaction when the user clicked Confirm and handed
that second build to the wallet. A review measured the failure directly: rewards
moved from 8 ADA to 50 ADA between review and confirm, so the dialog showed 8
ADA while the wallet signed a 50 ADA withdrawal. The same silent rebuild let an
action sign a different amount than the dialog had shown when options changed or
a prior build was still in flight.

## Decision

The live API (`frontend/src/api/live.ts`) signs only the prepared transaction
that `buildTx` built for the review step, or refuses to sign at all:

- `buildTx` clears any earlier prepared build, bumps a sequence counter so
  out-of-order completions cannot overwrite a newer build, and stores the built
  transaction with its `preparedKey` (action kind and options: group/pool,
  deposit amount, or reclaim amount/`'all'`) and the current account cache
  generation (`genFor('acct:')`).
- Every action (`open`, `deposit`, `withdraw`, `reclaim`, `close`) calls
  `requirePrepared`. If no prepared build exists for that exact key and cache
  generation, it throws a typed `REVIEW_EXPIRED` error and sends nothing to the
  wallet. Consuming a build clears it in `finally`.
- In `TxDialog` (`frontend/src/dialogs.tsx`, state machine in
  `frontend/src/txDialogState.ts`), `isDialogConfirmReady` enables the Confirm
  button only when the completed build matches the current `dialogReqKey` and no
  build, refresh, signing, or confirmation check is in flight. On
  `REVIEW_EXPIRED`, the dialog refreshes account state, rebuilds, displays the
  new amounts, and requires a new click.

## Consequences

- **Buys:** The bytes handed to `signTx` match the fees, amounts, and outputs
  shown on screen, and each user action builds the transaction once instead of
  twice.
- **Costs:** If rewards or account state change while the dialog is open, the
  user sees a notice that figures were out of date and clicks Confirm again once
  the updated build returns.
- **Verification:** `frontend/src/api/live.test.ts` checks the signed CBOR
  outputs, certificates, and parameters against the reviewed build and verifies
  refusal on mismatched keys, cache invalidation, and stale builds;
  `frontend/src/dialogs.test.tsx` tests the confirm-button guard in a mounted
  DOM.

## Left out

- A wallet extension's own transaction summary remains the user's independent
  check on what `signTx` signs and is outside Vigil's control.

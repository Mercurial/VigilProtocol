# 0014: After signing, a transaction is submitted, rejected or unknown

## Status

Accepted (2026-12-10)

## Context

In the first real-browser run on preprod through public Koios, 4 of 10 submits
failed on broken or lagging nodes, and each failure asked the user for a second
signature. Review then found sequences where double failures (a wallet timeout
or network error followed by a 504 or "inputs already spent" from the provider)
told the user "nothing was sent" even though the signed transaction had landed,
inviting a duplicate deposit.

## Decision

After `built.sign()` (`signAndSubmit` in `frontend/src/api/live.ts`), `txHash`
is derived from the signed CBOR rather than trusted from a backend response. The
signed bytes go to `wallet.submitTx` first; on any non-ledger failure (or if the
wallet lacks `submitTx`), the same bytes go to `provider.submitTx` with no
second signature. There are strictly three outcomes:

- **Submitted:** a path returned the matching 64-hex hash (or one chain lookup
  found it). The app waits up to 180 seconds (`CONFIRM_TIMEOUT_MS`) and
  refreshes session and account state (15-second cap in `finalizeConfirmedTx`)
  before showing Confirmed.
- **Rejected:** `isRecognisedLedgerRejection` (`frontend/src/api/provider.ts`)
  matched a ledger predicate failure and no transient 4xx/5xx, timeout, or
  network error. Only here may the app say nothing was sent. Inputs-spent
  answers are the exception: they first look up `txHash` on chain. Found becomes
  Submitted; unseen for a hash already recorded as uncertain this session stays
  Unknown; otherwise the dialog says the transaction was not accepted and asks
  the user to check recent wallet activity without claiming "nothing was sent"
  or "Your ADA is not affected."
- **Unknown:** everything else (network errors, timeouts, 429/5xx, hash
  mismatches, inputs-spent on the fallback path). Stored as pending
  (`uncertain: true`) and in the session's `uncertainTxs` set; Confirm stays
  disabled for up to 180 seconds, with one final lookup on timeout whether the
  dialog is open or closed.

## Consequences

- **Buys:** One signature per transaction even across broken submit backends,
  and no false "nothing was sent" on transient errors or lagging lookups for
  uncertain hashes.
- **Costs:** A user waits up to three minutes before retrying after a double
  failure. A duplicate deposit remains possible if the user confirms again after
  "not seen on chain" and the first transaction lands later (both stay at the
  user's own account address and remain reclaimable).

- **Not verified:** the error objects that real wallet extensions return from
  `submitTx`. No wallet extension has been tried yet; the classifier was
  written against the ledger's failure names and the error shapes of the MeshJS
  providers and the CIP-30 standard.

## Left out

- Validity intervals (`invalidHereafter`): `Account` sets no TTL today. A short
  TTL would make "it can no longer land" provable once the slot passes, at the
  cost of expiry failures during slow wallet approvals and slot-clock skew
  across providers.

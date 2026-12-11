# 0014: After signing, a transaction is submitted, rejected or unknown

## Status

Accepted (2026-12-10)

## Context

In the first real-browser run on preprod through public Koios, 4 of 10 submits
failed on broken or lagging nodes, and each failure asked the user to sign
again. Review then found cases where two failures in a row (a wallet timeout or
network error, then a 504 or "inputs already spent" from the provider) told the
user "nothing was sent" although the signed transaction had landed. That
invites a duplicate deposit.

## Decision

After signing, the app derives `txHash` from the signed CBOR instead of trusting
a backend's answer. It sends the signed bytes to `wallet.submitTx` first. On
any failure that is not a ledger rejection, or if the wallet has no `submitTx`,
it sends the same bytes to `provider.submitTx`, with no second signature. There
are exactly three outcomes.

Submitted: a path returned the matching hash, or one lookup found it on chain.
The app waits up to 180 seconds (`CONFIRM_TIMEOUT_MS`) and refreshes the session
and account before it shows Confirmed.

Rejected: `isRecognisedLedgerRejection` matched a ledger predicate failure and
there was no transient 4xx or 5xx, timeout or network error. Only here may the
app say nothing was sent. "Inputs already spent" is the exception: the app
first looks up `txHash` on chain. If found, the outcome is Submitted. If not
seen, and the hash was already recorded as uncertain this session, it stays
Unknown. Otherwise the dialog says the transaction was not accepted and asks the
user to check recent wallet activity, without claiming "nothing was sent" or
"Your ADA is not affected."

Unknown: everything else, such as network errors, timeouts, 429 and 5xx
answers, hash mismatches, and "inputs already spent" on the fallback path. The
transaction is stored as pending (`uncertain: true`) and in the session's
`uncertainTxs` set. Confirm stays disabled for up to 180 seconds, with one last
lookup when time runs out, whether or not the dialog is open.

## Consequences

Each transaction needs one signature, even when submit backends fail, and
transient errors or slow lookups for uncertain hashes never produce a false
"nothing was sent".

After two failures in a row a user may wait up to three minutes before
retrying. A duplicate deposit is still possible if the user confirms again
after "not seen on chain" and the first transaction lands later. Both deposits
stay at the user's own account address and can be reclaimed.

Not verified: the error objects that real wallet extensions return from
`submitTx`. No wallet extension has been tried yet. The classifier was written
against the ledger's failure names and the error shapes of the MeshJS providers
and the CIP-30 standard.

## Left out

- Validity intervals (`invalidHereafter`). `Account` sets no TTL today. A short
  TTL would make "it can no longer land" provable once the slot passes, at the
  cost of expiry failures during slow wallet approvals and slot-clock skew
  between providers.

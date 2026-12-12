# 0015: Chain providers for the web app

## Status

Accepted (2026-12-10; updated 2026-12-11)

## Context

The web app has no backend. Every chain read, and every fallback submit, runs
in the user's browser against a provider the user configures. Two outside
facts shaped the design. Public Koios (`api.koios.rest`, `preprod.koios.rest`,
`preview.koios.rest`) leaves out `Access-Control-Allow-Origin` on data
responses ([FRICTION](../FRICTION.md) entry 14), so browsers block direct
requests. Demeter answers CORS preflights and 401s with
`access-control-allow-origin: *`, and takes its API key in the hostname.

## Decision

A provider saved in the app (in `localStorage`, key `vigil.provider.v1`)
overrides the environment defaults. Without one, the order is
`VITE_INDEXER_URL` → `VITE_DEMETER_API_KEY` → `VITE_BLOCKFROST_PROJECT_ID` →
`VITE_BLOCKFROST_URL` → `VITE_KOIOS_URL` / `VITE_KOIOS_TOKEN`. The off-chain
order is unchanged. The provider dialog lists Demeter, Blockfrost and Koios, in
that order.

Demeter URLs are built by `demeterUrl`, shared with the off-chain code, from
the network in `deployment.json`. It rejects invalid DNS labels (1–63 chars of
`[A-Za-z0-9_-]`, no leading or trailing hyphen). Because the key sits in the
hostname, the app strips Demeter hostname keys and `dmtr_…` tokens from every
error message it shows and drops raw axios causes. The sidebar shows only
`Demeter`, and reopening the dialog shows the key masked without putting it in
the DOM. HTTP 401 or 403 from Demeter becomes `"Demeter did not accept this key
for <network>."` (the app wraps `BlockfrostProvider.fetchAddressUTxOs` so MeshJS
does not turn the error into `[]`).

For `just frontend`, Vite proxies `/koios/{mainnet,preprod,preview}`. Custom
Koios URLs and Node or Vitest runs are not proxied.

Reads and evaluation calls retry HTTP 429 three times (1 s, 2 s, 4 s backoff,
honouring `Retry-After` up to 30 s) before saying the provider is limiting
requests. Only a transaction build adds that nothing was sent.
`POST tx/submit` is never retried; a failure there follows the Unknown outcome
of ADR [0014](0014-post-sign-three-outcomes.md).

## Consequences

There is no backend, the browser talks to Demeter directly, Koios works locally
without a key, and keys do not leak into errors or the DOM.

A static deployment needs Demeter, Blockfrost, a Koios endpoint with CORS, or
its own proxy. Rate-limit retries add about 7 seconds to a request with the
default backoff, and up to 90 seconds when the provider's `Retry-After` is
honoured.

Verified on preprod with a real Demeter key (Free tier) on 11 December 2026:

- 19 of 19 endpoint checks answered as the app expects, with
  `Access-Control-Allow-Origin: *` on GET and on the preflight. A junk submit
  got HTTP 400 with the ledger's decoder error.
- 40 concurrent requests all answered HTTP 200, in 357 ms.
- The operator command made a dry pass in 4 s and found 2 accounts. The preprod
  operator service was switched to Demeter that day.
- A browser run made 88 requests to Demeter and none to Koios, with no 429 and
  no 5xx, and the key never on screen or in the console. It made a 10 ADA
  deposit
  (`17e1177f54219e2f5f277183fcca9b3ba8e5e1df30db880ea9a337a3f6f8e2d7`) and took
  10 ADA back with the wallet's submit made to fail, so the app sent the same
  signed bytes through Demeter (`POST /tx/submit`, HTTP 200 in 189 ms;
  `d813db9215abc3fea851b43c31b2f59ee60967ed1e28645f98d8af513c5a6883`).

Not tested: mainnet and Demeter's paid tiers.

## Left out

- A proxy hosted by the app. It adds infrastructure.
- Demeter's header-auth endpoint. Hostname auth keeps one URL builder shared by
  `off-chain` and `frontend`.

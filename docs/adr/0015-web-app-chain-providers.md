# 0015: Chain providers for the web app

## Status

Accepted (2026-12-10; updated 2026-12-11)

## Context

The web app has no backend: every chain read and fallback transaction submit
runs in the user's browser against a provider the user configures. Two external
constraints shaped the design. Public Koios (`api.koios.rest`,
`preprod.koios.rest`, `preview.koios.rest`) omits `Access-Control-Allow-Origin`
on data responses (`docs/FRICTION.md` entry 14), blocking direct browser
requests. Demeter, by contrast, answers CORS preflights and 401s with
`access-control-allow-origin: *` and authenticates through an API key in the
hostname.

## Decision

Provider selection and resilience live in `frontend/src/api/provider.ts`,
`frontend/src/dialogs.tsx`, and `frontend/vite.config.ts`:

- **Order and storage:** a choice saved in `localStorage` (`vigil.provider.v1`)
  overrides env defaults. Env precedence is `VITE_INDEXER_URL` →
  `VITE_DEMETER_API_KEY` → `VITE_BLOCKFROST_PROJECT_ID` →
  `VITE_BLOCKFROST_URL` → `VITE_KOIOS_URL` / `VITE_KOIOS_TOKEN` (off-chain order
  is unchanged). `ProviderDialog` lists **Demeter**, **Blockfrost**, and
  **Koios** in that order.
- **Demeter URL and redaction:** `demeterUrl` (`off-chain/src/demeter.ts`,
  shared with off-chain) builds the hostname URL from `deployment.json`'s
  network and rejects invalid DNS labels (1–63 chars of `[A-Za-z0-9_-]`, no
  leading/trailing hyphen). Because the key sits in the hostname,
  `redactSecrets` strips Demeter hostname keys and `dmtr_…` tokens from every
  error message the app shows (`safeErrorMessage`,
  `formatBrowserProviderError`), raw axios causes are dropped, the sidebar shows `Demeter` only,
  and reopening the dialog shows the key masked without placing it in the DOM.
  HTTP 401/403 from Demeter maps to `"Demeter did not accept this key for
  <network>."` (wrapping `BlockfrostProvider.fetchAddressUTxOs` so MeshJS does
  not swallow it into `[]`).
- **Koios proxy:** `vite.config.ts` proxies `/koios/{mainnet,preprod,preview}`
  for `just frontend`; custom Koios URLs and Node/Vitest runs are untouched.
- **HTTP 429 retries:** reads (`createRetryFetch` and the axios interceptor) and
  evaluation endpoints retry HTTP 429 three times (1 s, 2 s, 4 s backoff,
  honouring `Retry-After` up to 30 s) before reporting that the provider is
  limiting requests; only a transaction build adds that nothing was sent.
  `POST tx/submit` is never retried and follows ADR 0014's Unknown
  outcome.

## Consequences

- **Buys:** No backend, direct browser access to Demeter, working local Koios
  with no key, and no key leakage in errors or DOM.
- **Costs:** A static deployment needs Demeter, Blockfrost, a CORS-enabled Koios
  endpoint, or its own proxy. Rate-limit retries add about 7 seconds
  to a request with the default backoff, and up to 90 seconds when the
  provider's `Retry-After` is honoured.
- **Verified:** run on preprod with a real Demeter key (Free tier) on
  11 December 2026:
  - 19 of 19 endpoint checks answered as the app expects, with
    `Access-Control-Allow-Origin: *` on GET and on the preflight; a junk submit
    answered HTTP 400 with the ledger's decoder error.
  - 40 concurrent requests all answered HTTP 200, in 357 ms.
  - The operator command made a dry pass in 4 s and found 2 accounts; the
    preprod operator service was switched to Demeter that day.
  - A browser run made 88 requests to Demeter and none to Koios, with no 429
    and no 5xx, and the key never on screen or in the console. It made a 10 ADA
    deposit
    (`17e1177f54219e2f5f277183fcca9b3ba8e5e1df30db880ea9a337a3f6f8e2d7`) and took
    10 ADA back with the wallet's submit made to fail, so the app sent the same
    signed bytes through Demeter (`POST /tx/submit`, HTTP 200 in 189 ms;
    `d813db9215abc3fea851b43c31b2f59ee60967ed1e28645f98d8af513c5a6883`).
  - Not tested: mainnet, and Demeter's paid tiers.

## Left out

- An app-hosted proxy (adds infrastructure) and Demeter's header-auth endpoint
  (hostname-auth keeps one shared URL builder across `off-chain` and `frontend`).

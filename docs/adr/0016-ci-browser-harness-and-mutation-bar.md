# 0016: CI on x86-64, browser E2E testing, and mutation-checked tests

## Status

Accepted (2026-12-10; updated 2026-12-11)

## Context

Development ran on Apple silicon inside a Linux arm64 container, with a local
Docker shim around `bloxbean/yaci-cli`, because `@bloxbean/yaci-devkit`
`0.12.0` publishes no Linux arm64 binary ([FRICTION](../FRICTION.md) entry 3).
That left two gaps. Nobody had checked the build and devnet suite on a clean
x86-64 host with the stock Yaci CLI. And every automated test signed with a
Node key wallet; none clicked through the web app in a browser with a CIP-30
wallet.

## Decision

Verification has three layers.

CI on a second machine: every pull request and every push to `master` runs on
`ubuntu-24.04` (x86-64) with Node 22, Aiken `v1.1.24` and the stock
`@bloxbean/yaci-devkit@0.12.0` npm CLI. It runs `just build`,
`CARDANO_INIT_REQUIRE_DEVNET=1 just test`, `just test-frontend-e2e` and
`just test-e2e`. The last drives real Chromium through Playwright against the
local multi-pool devnet, using the devnet-only built-in wallet (see
[0017](0017-local-devnet-is-the-main-flow.md)).

A preprod browser harness outside the repository: it drives the real web app on
preprod in headless Edge over the Chrome DevTools Protocol, with an injected
CIP-30 wallet backed by a local throwaway preprod key. It stays out of the
repository so no preprod keys or flaky public-network dependencies reach CI.
Results and defects are recorded in pull request #20. Transaction hashes from
those runs are not published.

A mutation bar for unit and DOM tests: for safety-critical web app logic
(signing only what was reviewed, the three submit outcomes, error
classification, and Demeter validation, redaction and retry), each guard is
checked by hand during review. The author or reviewer changes or removes the
code and confirms that a test in `frontend/src/api/live.test.ts` or
`frontend/src/dialogs.test.tsx` fails. Not every change is caught (20 of 24 on
#24); the survivors are described in that pull request's review. No mutation
tool runs in CI.

## Consequences

The build is verified on x86-64 without the arm64 shim, and CI runs the full
local devnet lifecycle in real Chromium (`just test-e2e`). Preprod browser
runs caught real defects: Koios CORS in #13, Confirmed shown before the refresh
in #20, and the submit fallback. Unit tests are checked against concrete
mistakes rather than line counts.

Preprod browser runs are manual and not gated in CI. A CI run takes about
twenty minutes, because `just test`, `just test-frontend-e2e` and
`just test-e2e` each start a devnet.

CI does not cover live preprod endpoints or browser wallet extensions (Lace,
Eternl, Typhon). Nobody has tried a wallet extension yet.

## Left out

- Running preprod transactions in GitHub Actions. It needs funded testnet
  secrets in CI and fails when public preprod indexers are flaky.

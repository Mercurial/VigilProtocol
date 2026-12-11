# 0016: CI on x86-64, browser E2E testing, and mutation-checked tests

## Status

Accepted (2026-12-10; updated 2026-12-11)

## Context

Local development ran on Apple silicon inside a Linux arm64 container with a
local Docker shim around `bloxbean/yaci-cli` because `@bloxbean/yaci-devkit`
`0.12.0` publishes no Linux arm64 binary (`docs/FRICTION.md` entry 3). That left
two gaps: nobody had verified the build and devnet suite on a clean x86-64 host
with the stock Yaci CLI, and every automated test signed with a Node key wallet
rather than clicking the web app in a browser with a CIP-30 wallet.

## Decision

Verification is split across three layers:

- **Second-machine CI (`.github/workflows/ci.yml`):** every pull request and
  every push to `master` runs on `ubuntu-24.04` (x86-64) with Node 22, Aiken
  `v1.1.24`, and the stock `@bloxbean/yaci-devkit@0.12.0` npm CLI, executing
  `just build`, `CARDANO_INIT_REQUIRE_DEVNET=1 just test`,
  `just test-frontend-e2e`, and `just test-e2e` (real Chromium via Playwright
  against the local multi-pool devnet using the devnet-only built-in wallet;
  see [0017](0017-local-devnet-is-the-main-flow.md)).
- **Preprod browser harness (outside the repo):** driving the real web app on
  preprod in headless Edge over the Chrome DevTools Protocol with an injected
  CIP-30 signing wallet (backed by a local throwaway preprod key) stays outside
  the repository so no preprod keys or flaky public-network dependencies enter
  CI. Results and defects found are recorded in pull request #20. Transaction
  hashes from those runs are not published.
- **Mutation bar for unit and DOM tests:** for safety-critical web app logic
  (review-before-sign, three-outcome submit handling, error classification,
  Demeter validation/redaction/retry), each guard is checked by hand during review: the
  author or the reviewer changes or removes the code and confirms that a test
  in `frontend/src/api/live.test.ts` or `frontend/src/dialogs.test.tsx` fails.
  Not every such change is caught (20 of 24 on #24); the survivors are described
  in the pull request's review. No mutation tool runs in CI.

## Consequences

- **Buys:** Clean verification on x86-64 without the arm64 shim, real Chromium
  browser coverage of the full local devnet lifecycle in CI (`just test-e2e`),
  real-browser defects caught on preprod (Koios CORS in #13, premature Confirmed
  before refresh in #20, submit fallback), and unit tests checked against
  concrete mistakes rather than line counts.
- **Costs:** Preprod browser runs are manual and not gated in CI; CI takes about
  twenty to twenty-five minutes per run because `just test`,
  `just test-frontend-e2e`, and `just test-e2e` each spin up a devnet.
- **What CI does not cover:** live preprod endpoints and third-party browser
  wallet extensions (Lace, Eternl, Typhon). No wallet extension has been tried
  by anyone yet.

## Left out

- Running preprod transactions in GitHub Actions (requires funded testnet
  secrets in CI and fails on public preprod indexer flakiness).

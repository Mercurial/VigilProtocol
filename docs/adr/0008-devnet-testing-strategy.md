# 0008: Full lifecycle tests on a one-minute-epoch devnet

## Status

Accepted (2026-12-10)

## Context

Vigil's most critical path is withdrawing real staking rewards with the tagged
treasury fee output and verifying ledger accounting end to end. On Cardano,
staking rewards arrive only after several epoch boundaries (snapshot, active
stake, reward calculation, payout). A preprod epoch lasts five days, which makes
waiting for real rewards in an automated test suite impractical. Unit tests and
emulators cannot catch real node, indexer, or ledger-rule mismatches on their
own.

## Decision

The full lifecycle test (`off-chain/src/account.integration.test.ts`, driven by
`devnet/scripts/devnet-test.sh` via `CARDANO_INIT_REQUIRE_DEVNET=1 just test`)
runs against an ephemeral local Yaci DevKit devnet configured with 60-second
epochs (`--epoch-length 60`). It exercises Settings launch, account open,
deposit, operator rebalance, unauthorized operator rejections, pause and
unpause, real reward accrual (~4 epochs), reward withdrawal with fee, close
with 2 ADA deposit refund, and partial and full deposit reclaim in about five
minutes. Preprod is reserved for deployment and for testing everything except
real reward payouts (a zero withdrawal works there via `withdraw --allow-zero`).

## Consequences

- **Buys:** Repeatable end-to-end verification against a real Cardano node and
  Blockfrost-compatible indexer, including real reward distribution, in minutes
  instead of weeks.
- **Costs:** Requires Yaci DevKit (and a local Docker shim on Linux arm64; see
  `docs/FRICTION.md` entries 3–5), takes about five minutes per full run, and
  must cope with Yaci Store query stalls and sequential faucet top-ups (entry
  13).
- **Rules out:** Verifying real staking reward payouts automatically on preprod
  during normal development cycles.

See [0016](0016-ci-browser-harness-and-mutation-bar.md) for x86-64 CI, the
preprod browser harness, and the mutation bar for web app tests.

## Alternatives considered

- **Running full reward tests on preprod:** Rejected because a five-day epoch
  means waiting weeks for real rewards to arrive.
- **Unit and emulator tests only:** Rejected because they do not exercise live
  node submission, Settings timing against real slots, or real ledger reward
  payouts.

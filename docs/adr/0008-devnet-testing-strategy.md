# 0008: Full lifecycle tests on a one-minute-epoch devnet

## Status

Accepted (2026-12-10)

## Context

Vigil's most important path is withdrawing real staking rewards with the tagged
treasury fee, and checking the ledger's accounting end to end. Rewards arrive
only after several epoch boundaries (snapshot, active stake, reward
calculation, payout), and a preprod epoch lasts five days. Waiting for real
rewards in an automated test is impractical. Unit tests and emulators alone
cannot catch mismatches with a real node, indexer or ledger rules.

## Decision

The full lifecycle test runs against a throwaway local Yaci DevKit devnet with
60-second epochs (`--epoch-length 60`). It is started by
`devnet/scripts/devnet-test.sh`, through `CARDANO_INIT_REQUIRE_DEVNET=1 just test`.

In about five minutes it covers Settings launch, opening an account, deposit,
operator rebalance, rejected unauthorised operator actions, pause and unpause,
real rewards (about 4 epochs), reward withdrawal with the fee, close with the
2 ADA deposit refund, and partial and full reclaim.

While Settings is paused, the operator's re-delegation (to the same pool) fails
script evaluation, and the owner's zero-reward withdrawal confirms on chain.
The positive-reward withdrawal and the operator's move to a different pool
happen after Settings is resumed.

Preprod is kept for deployment and for testing everything except real reward
payouts. A zero withdrawal works there with `withdraw --allow-zero`.

## Consequences

End-to-end checks run repeatably against a real Cardano node and a
Blockfrost-compatible indexer, real reward distribution included, in minutes
instead of weeks.

The test needs Yaci DevKit (plus a local Docker shim on Linux arm64; see
[FRICTION](../FRICTION.md) entries 3–5), takes about five minutes per run, and
has to cope with Yaci Store query stalls and sequential faucet top-ups
(entry 13). Real reward payouts on preprod are not checked automatically during
normal development.

See [0016](0016-ci-browser-harness-and-mutation-bar.md) for CI on x86-64, the
preprod browser harness and the mutation bar for web app tests.

## Alternatives considered

- Run the full reward tests on preprod. Rejected: with five-day epochs, real
  rewards take weeks to arrive.
- Unit and emulator tests only. Rejected: they do not exercise live node
  submission, Settings timing against real slots, or real reward payouts.

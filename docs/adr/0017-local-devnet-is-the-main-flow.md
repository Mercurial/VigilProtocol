# 0017: Local multi-pool devnet is the main flow

## Status

Accepted (2026-12-11; amended 2026-12-11)

## Context

On Cardano preprod an epoch lasts five days, staking rewards take three to four
epochs (15 to 20 days) to arrive, and nobody controls when a pool retires, saturates or stops producing
blocks. Someone trying Vigil on preprod cannot watch the operator react to an
incident, see real rewards arrive and withdraw with the 5% fee in one sitting.

The web app used to have a sample-data mode, backed by a mock API and a scenario
switcher. It exercised neither the validators nor real transactions.

## Decision

`just dev` at the repository root is the main way to run Vigil end to end. It
starts a local chain, a devnet service and the web app.

The chain is Yaci DevKit with 60-second epochs and `--block-time 2`, which gives
`activeSlotsCoeff = 0.5`, `securityParam = 5` and `slotLength = 1`. Both
stability windows (`3k/f = 30`, `4k/f = 40`) fit inside the epoch. Four real
`cardano-node` block producers join it: `NORTH` (1% margin), `TIDE` (3%), `REEF`
(8%) and `GULL` (20%), each with a 170 ADA fixed cost, a 10,000 ADA pledge and
1,000,000 ADA of owner stake, all registered in the same epoch. The nodes are
wired in a full mesh. `vigil devnet-setup` then registers 28 more pools and
launches the ContractsLibrary Settings (`core` 16, `solo` 8, `green` 8).

Startup is declared ready only when all five nodes agree on the tip within two
blocks, Yaci Store lags by at most two blocks, and each of the four pools has
produced a block in each of the last two completed epochs. Every producing pool
therefore starts eligible, with real block counts (zero before a pool starts
forging).

The devnet service (`vigil devnet-service`) listens only on `127.0.0.1` and is
reached through the app's `/devnet-api` proxy. It tracks real block counts from
Yaci Store for all 32 registered pools. The 28 pools without a node therefore
show zero blocks and fail the normal `no_blocks` rule, with zero saturation and
no return figure. For the four producing pools only, it serves seeded
saturation and return estimates and lets the app set a pool's state
(`healthy`, `saturated`, `retiring`, `stopped`); it refuses that for pools
without a node. `stopped` (**Stop blocks**) masks the last two completed
epochs' block counts as zero in the devnet metrics; it neither stops the node
nor deletes any blocks. The service also tops up the devnet wallet and runs the
real operator pass every 15 seconds, with the cool-down for moves made for
better returns cut from 3 epochs to 1 (`cooldownEpochs: 1`, shown in the UI).
Moves after an incident never wait, on any network.

Sample-data mode is removed. In its place, on a loopback devnet only, the app
offers a built-in browser wallet funded with 10,000 test ADA from the local
faucet. It is left out of production builds and refuses to start anywhere but a
loopback devnet, so preprod visitors never load it.

Preprod stays as it was: `just frontend` joins a running devnet when the root
`.env` sets `INDEXER_URL`, and otherwise targets the preprod deployment with a
Demeter, Blockfrost or Koios provider the user supplies.

## Consequences

One command runs the whole staking lifecycle in a real browser in about ten
minutes: real Plutus V3 scripts, real transactions, real re-delegations by the
operator and real rewards across four block producers, with no wallet extension
or provider key. It also makes the browser end-to-end test (`just test-e2e`)
possible.

It needs Yaci DevKit, about four minutes of warm-up while the four producers
forge through two completed epochs, and about 1.4 GB of RAM. Saturation, return
estimates and incident toggles for the four producing pools are simulated,
because Yaci Store has no pool-metrics endpoints; baseline block counts for all
32 pools come from the chain.

The app can no longer be browsed without either running `just dev` or
configuring a preprod provider.

## Amendment (2026-12-11)

Originally the simulator invented block counts, saturation and return figures
for the 28 pools without nodes and ranked `KELP` first in `core`, so new
accounts opened on a pool that could never pay rewards. That special case
(`LEAD_SIMULATED_TICKERS`) and all invented production figures for pools without
a node were removed: a pool that pays nothing must never be chosen, and
baseline block counts are real for every pool on the devnet.

The amendment also recorded the opening rule of the time: a new account opened
on the wallet's current pool if it was eligible in the selected group, and
otherwise on the highest-return eligible pool (`NORTH` in `core` and `solo`,
`REEF` in `green` at startup). If no pool in a group was eligible, the app
blocked opening in that group and the operator stayed (`no_eligible_pool`).
[ADR 0018](0018-automatic-opening-on-core.md) records the change from that rule
to Automatic opening.

## Alternatives considered

- A single-node Yaci devnet. Rejected: one genesis pool leaves no second paying
  pool to move to after an incident.
- Yaci's `--enable-multi-node`. Rejected: it gives only three 0%-margin genesis
  pools, without persisted cold keys.
- 30-second epochs with `--block-time 1` (`activeSlotsCoeff = 1.0`, `k = 5`).
  Rejected: every pool won every slot, causing slot battles every second, peer
  demotions and dropped mempool transactions under browser load.
- 20- or 30-second epochs with `--block-time 2` (`k = 3`), and 50-second epochs
  with `--block-time 2` (`k = 4`). Rejected: `k = 3` stalled Yaci Store for good
  once the extra producers entered active stake, and `k = 4` falls below
  `k = 5`. `--epoch-length 60 --block-time 2` keeps `k = 5` and `f = 0.5`.
- Keeping sample-data mode alongside `just dev`. Rejected: a parallel mock API
  would drift from real chain behaviour.

# 0017: Local multi-pool devnet is the main flow

## Status

Accepted (2026-12-11; amended 2026-12-11)

## Context

On Cardano preprod, an epoch lasts five days, staking rewards take 10 to 15 days
to arrive, and nobody controls when a stake pool retires, saturates, or stops
producing blocks. A user evaluating Vigil on preprod cannot watch the operator
react to an incident, see real rewards accrue, and withdraw with the 5% fee in a
single session. Previously the web app carried a sample-data mode backed by a
mock API and scenario switcher, which exercised neither the on-chain validator
nor real transactions.

## Decision

`just dev` at the repository root (`devnet/scripts/dev.sh`) is the primary way
to run Vigil end to end locally:

- **Multi-pool 60-second devnet:** Yaci DevKit runs with 60-second epochs and
  `--block-time 2`, which generates `activeSlotsCoeff = 0.5`, `securityParam = 5`,
  and `slotLength = 1` (read back from `shelley-genesis.json` and printed at
  startup; stability windows `3k/f = 30` and `4k/f = 40` both fit inside the
  60-second epoch). `devnet/scripts/start-producers.sh` adds four real
  `cardano-node` block producers (`NORTH` 1%, `TIDE` 3%, `REEF` 8%, `GULL` 20%
  margin; 170 ADA fixed cost; 10,000 ADA pledge; 1,000,000 ADA owner stake),
  submits all four pool registrations in the same epoch, configures every node
  with a non-self full-mesh `localRoots` topology (`advertise: false`,
  `trustable: true`, `valency: 4`, `useLedgerAfterSlot: -1`), and restarts
  `node-1` once with the new topology so it establishes all four outbound
  connections (because `SIGHUP` reloaded `localRoots` in logs without waking
  `node-1`'s P2P governor to dial out). `vigil devnet-setup` registers 28
  additional pools in batched transactions and launches ContractsLibrary
  Settings (`core` 16, `solo` 8, `green` 8). Before declaring ready,
  `start-producers.sh --verify-chain` checks that all five nodes report the same
  tip (within two blocks), Yaci Store lag is at most two blocks, and `node-1`'s
  chain contains at least one block from each of the four pools in each of the
  last two completed epochs so every producing pool starts genuinely eligible
  with real block counts (zero before a pool starts forging).
- **Devnet service:** `vigil devnet-service` (`off-chain/src/devnetService.ts`)
  binds to `127.0.0.1` with no CORS headers (reached by the app only through the
  Vite `/devnet-api` proxy), tracks deduplicated per-height real block counts
  from Yaci Store for all 32 registered pools (zero for the 28 pools without
  nodes, which therefore fail the normal `no_blocks` rule with zero saturation
  and no return figure), serves deterministic saturation, return estimates, and
  incident toggles (`POST /pools/:id/state` for `healthy`, `saturated`,
  `retiring`, `stopped`, refused with HTTP 400 for pools without a node) only
  for the four producing pools (`off-chain/src/simulator.ts`). **Stop blocks**
  masks the last two completed epochs' counts as zero in devnet metrics; it
  neither shuts down the node nor deletes any blocks. The service logs a
  warning if `node-1`'s tip falls more than three blocks behind any producer,
  exposes serialized `POST /topup`, and runs the real operator pass every 15 seconds.
  New accounts open on the wallet's current pool if it is eligible in the
  selected group; otherwise they open on the highest-return eligible pool
  (`NORTH` in `core` and `solo`, `REEF` in `green` at startup). If no pool in a
  group is eligible, the app blocks opening in that group and the operator
  stays (`no_eligible_pool`). The devnet operator shortens the return-driven
  cool-down from 3 epochs to 1 epoch (`cooldownEpochs: 1`, shown in the UI and
  exposed via `GET /config`) so return-driven moves fit a short local session;
  incident moves never wait for cool-down on any network.
- **Built-in devnet wallet and removal of sample-data mode:** `mock.ts`,
  `mode.ts`, the scenario switcher, and `?dialog=` forced states are removed. On
  a local loopback Yaci devnet only (`localhost`, `127.0.0.1`, `[::1]`, or the
  same-origin `/yaci-api` proxy, joined exclusively through the root `.env` on
  `vite serve`), the web app offers a built-in browser key wallet
  (`frontend/src/api/devnetWallet.ts`) gated out of production builds so neither
  it nor `MeshWallet` enters the `AppShell` chunk loaded by preprod visitors,
  refusing to construct off a loopback devnet, and auto-funded with 10,000 test
  ADA from the local faucet.
- **Preprod stays intact:** `just frontend` auto-joins a running local devnet
  when the root `.env` sets `INDEXER_URL`; when blank, it targets the live
  preprod deployment in `frontend/src/deployment.json` with a user-supplied
  Demeter, Blockfrost, or Koios provider.

## Consequences

- **Buys:** One command runs the complete staking lifecycle in a real browser in
  about ten minutes with real Plutus V3 scripts, real transactions, real
  operator re-delegations, and real staking rewards across four distinct block
  producers, with no wallet extension or provider key required. It also enables
  an in-repo Playwright browser E2E test (`just test-e2e`).
- **Costs:** Needs Yaci DevKit, about four minutes of startup warmup
  until all four producers have forged across two completed active epochs, and
  about 1.4 GB RAM for five `cardano-node` processes plus Yaci Store. Saturation,
  return estimates, and incident toggles for the four producing pools are
  simulated because Yaci Store exposes no pool-metrics endpoints; baseline
  block counts for all 32 pools come from the chain.
- **Rules out:** Browsing the app without either running `just dev` locally or
  configuring a preprod provider.

## Amendment (2026-12-11)

Originally the simulator invented block counts, saturation, and return figures
for the 28 pools without nodes and ranked `KELP` first in `core`, so new
accounts opened on a pool that could never pay rewards. That special case
(`LEAD_SIMULATED_TICKERS`) and all fabricated production metrics for
non-producing pools were removed: a pool that pays nothing must never be chosen,
and baseline block production figures are real for every pool on the devnet.

## Alternatives considered

- **Single-node Yaci devnet:** Rejected because one genesis pool leaves no
  second reward-paying pool to move onto after an incident.
- **Yaci `--enable-multi-node`:** Rejected because it provides only three
  0%-margin genesis pools without persisted cold keys.
- **30-second epochs with `--block-time 1` (`activeSlotsCoeff = 1.0`, `k = 5`):**
  Rejected because every pool won 100% of slots, creating five-way slot battles
  every second, peer demotions, and dropped mempool transactions under browser
  load.
- **20-second or 30-second epochs with `--block-time 2` (`k = 3`), and 50-second
  epochs with `--block-time 2` (`k = 4`):** Rejected because `k = 3` stalled
  Yaci Store permanently once the extra producers entered active stake and
  `k = 4` dropped below `k = 5`. `--epoch-length 60 --block-time 2` preserves
  `k = 5` and `f = 0.5`.
- **Keeping sample-data mode alongside `just dev`:** Rejected to avoid
  maintaining a parallel mock API that can drift from real chain behaviour.

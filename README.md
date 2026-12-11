# Vigil

Vigil is a non-custodial stake delegation manager for Cardano. Delegators pick
a pool and forget it; pools retire, fill up, or stop making blocks, and the
stake keeps earning less or nothing. Vigil keeps a user's stake on a healthy
pool without ever taking control of their ADA or rewards.

![The Vigil web app on a local devnet: 5,000 test ADA staked with the pool NORTH, 51.4 ADA of rewards available (48.8 ADA after the 5% fee), and the operator's move from KELP to NORTH under Recent activity](docs/img/overview.png)

*A local run: the operator has moved the account off a pool that stopped making
blocks, and two epochs of real rewards are waiting, with the 5% fee shown
before withdrawal.*

Run the full lifecycle locally in about ten minutes with `just dev`; see
[Run it locally](#run-it-locally). For the live public-network deployment, see
[Preprod deployment](#preprod-deployment).

## Run it locally

On preprod an epoch lasts five days and staking rewards take three to four
epochs to arrive. Running Vigil locally uses a Yaci DevKit devnet with
60-second epochs so you can watch pool incidents, automatic operator
re-delegations, real staking rewards, and the 5% withdrawal fee in one sitting,
with no wallet extension and no provider key.

Requirements: [just](https://just.systems), [Aiken](https://aiken-lang.org)
`v1.1.24`, Node.js `>= 22` and `npm`, and
[Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`;
see [docs/FRICTION.md](docs/FRICTION.md) for Linux arm64 Docker notes).

Start everything with one command from the repository root:

```bash
just dev
```

Startup takes about four minutes (including verifying that all four
producing pools have forged blocks on one chain with `node-1` across two
completed epochs) and prints `Vigil is running at http://localhost:5173`. To
open the web app from another machine (for example when `just dev` runs inside a
container, VM, or remote host), run `FRONTEND_HOST=0.0.0.0 just dev` to listen
on all interfaces; the built-in devnet wallet uses test keys created in the
browser. Anyone who can reach that port can use the app, its test wallet, the
devnet faucet, and the pool controls, so run it only on a network you trust. It
starts:

- A local Yaci DevKit devnet with 60-second epochs (`--block-time 2`,
  `activeSlotsCoeff = 0.5`, `securityParam = 5`).
- Four real `cardano-node` block-producing pools (`NORTH` 1%, `TIDE` 3%, `REEF`
  8%, and `GULL` 20% margin) wired into the devnet alongside Yaci's genesis node.
- 28 additional registered pools and a ContractsLibrary Settings UTxO with three
  curated groups (`core` 16, `solo` 8, `green` 8).
- The local devnet service (`vigil devnet-service`), which tracks real block
  counts for all 32 pools, serves simulated saturation and return estimates for
  the four producing pools, and runs the real Vigil operator pass every 15
  seconds.
- The Vigil web app at `http://localhost:5173`.

Once an account is open, the terminal prints a line for each account the
operator checks and each move it submits, and warns when a pass does not come
back or an account cannot be read.

Walk-through (about 10 minutes):

1. Open `http://localhost:5173` and click **Launch app**.
2. Click **Connect wallet** and pick **Devnet wallet (test keys, this machine
   only)**. It creates a local browser key and funds itself with 10,000 test ADA
   from the devnet faucet (use the wallet menu to top up another 10,000 test ADA
   at any time).
3. Click **Open account** on the `core` group. Vigil prefers your wallet's
   current pool if it is eligible in the group; otherwise it picks the
   highest-return eligible pool (`NORTH` for a fresh wallet). Review the 2 ADA
   refundable deposit and network fee, then confirm.
4. Click **Deposit ADA** and deposit `5000` ADA (so the 5% withdrawal fee clears
   the ~1.15 ADA ledger minimum output).
5. Open **Pools** to inspect the 16 pools in `core`: the four real block
   producers (`NORTH`, `TIDE`, `REEF`, `GULL`) come first, and pools without a
   node (such as `KELP`) show zero blocks, no return figure, and **Ineligible**.
   Return to **Overview**.
6. Wait about three to four minutes (3 to 4 epochs; watch the epoch countdown in
   the top bar) for real staking rewards from `NORTH` to arrive. Click
   **Withdraw**, compare the exact 5% treasury fee and network fee in the
   dialog, and confirm.
7. Under **Make something happen to your pool**, click **Stop producing blocks**
   on `NORTH`. This masks the last two completed epochs' block counts in the
   devnet metrics; the node keeps running and no blocks are deleted. Within
   about 15 seconds the operator submits a real on-chain
   re-delegation to `TIDE`, writes the reason under metadata label `84445`, and
   **Overview** and **Activity** update automatically; real rewards then arrive
   from `TIDE`.
8. Open **Account**, click **Close account** (returns the 2 ADA deposit and
   deregisters the account's staking script), then click **Move ADA to your
   wallet** to send the 5,000 ADA back.
9. Press `Ctrl-C` in the terminal to stop the stack and clear the temporary
   devnet files.

**What is real and what is simulated:** The five `cardano-node` processes,
Plutus V3 `account` validator, ContractsLibrary Settings UTxO, all 32 registered
pools, every transaction and fee, label `84445` metadata, operator
re-delegations, staking rewards from `NORTH`, `TIDE`, `REEF`, and `GULL`, and
baseline block counts for every pool come from the devnet chain and indexer. The
other 28 pools do not run nodes, so their real block counts are zero and Vigil's
normal `no_blocks` rule keeps stake off them. Because Yaci Store exposes no
pool-metrics endpoints, only saturation, return estimates, and user-triggered
incidents (`healthy`, `saturated`, `retiring`, `stopped`) on the four producing
pools are simulated. The devnet operator shortens the return-driven cool-down
from 3 epochs to 1 epoch (`cooldownEpochs: 1`); incident moves never wait for
cool-down on any network.

## Preprod deployment

Vigil is also deployed on the Cardano preprod testnet. When no local devnet is
running, `just frontend` targets this deployment, and an operator service checks
its accounts every 15 minutes.

| | |
|---|---|
| Settings policy ID | `827c819522336bb92eb1850aedcb9f885618b687405ac9cd6fc36b5d` |
| Settings token name | `73657474696e6773` (`settings`) |
| Settings script address | `addr_test1wzp8eqv4ygekhwfwkxzs4mwtn7y9vx9ksaq94jwddlpkkhgaa90ap` |
| Delay before a Settings change applies | 1 hour |
| Settings launch | [`64176f27…5643`](https://preprod.cardanoscan.io/transaction/64176f272a25c31f95d0df63eeab3468fe51a1aad3e135e312f68c8df8be5643) |
| Operator key hash | `3934da6ce47079b8d8cf180531dbc54014b833c85537f00aa65d6c76` |
| Fee treasury | `addr_test1qp9lthpv0yccg0sq8gnrgvpzvwdxwmpk89u08tptqkpa6x03tn3hwqp67ehht9t58sv8zul0k789j95nhyvqedm0tv6qluxvd4` |

Each account is the `account` validator with its own parameters (owner,
Settings instance, group, fee, treasury), so each account has its own script
hash. The live preprod account:

| | |
|---|---|
| Account script hash (its stake credential) | `b4550ebfced9cb8e1f76530dad6e62326ed0839208735f73285cc785` |
| Account address | `addr_test1yzydt3akmzjt5skyax2t9yjscv4ug83z9jlzwgzudq7wkwd5258tlnkeew8p7ajnpkkkuc3jdmgg8ysgwd0hx2zuc7zs774uct` |
| Reward address | `stake_test17z692r4lemvuhrslwefsmttwvgexa5yrjgy8xhmn9pwv0pgfp8t4y` |
| Opened, delegated to ADACT | [`08fa05d8…3a23`](https://preprod.cardanoscan.io/transaction/08fa05d832c561ecd571cddeef02e60928afe5c6261047ac28b9f7ee18c43a23) |
| Deposit of 1,000 tADA | [`a083f64b…1bd8`](https://preprod.cardanoscan.io/transaction/a083f64ba844455320aa5595435ae8115930d934cc5dbd5f4b80bd899bad1bd8) |
| Operator moved it to GRADA | [`091b25c5…c55e`](https://preprod.cardanoscan.io/transaction/091b25c5236afe883113bfd47a15b62342879af9f497cda2154fc8e7f936c55e) |

Group `core` holds twelve preprod pools. Ten pass Vigil's checks. Two are listed
to show what Vigil reacts to: ADACT has made no blocks since epoch 324, and
RUST1 is above the 90% saturation limit. The live account was opened on ADACT.
The operator's next pass moved it to GRADA, the best eligible pool, and wrote
the reason on chain under metadata label `84445`: code `no_blocks`, with no
blocks in either of the last two epochs. The pass after that left it where it
was.

![The Vigil web app on preprod: an account holding 1,000 test ADA on the pool GRADA, with the operator's move from ADACT under Recent activity](docs/img/overview-preprod.png)

*The live preprod account in the web app, after the operator moved it off ADACT
to GRADA.*

An earlier preprod account, opened before the validator checked the Settings
address itself, went through the rest of the lifecycle on preprod: the operator
moved it
([`61e28161…2473`](https://preprod.cardanoscan.io/transaction/61e28161b6641c1d5ffccf8f148c62ae58361e588649bd9755a837ce79d72473)),
its owner closed it
([`999d1b29…93af`](https://preprod.cardanoscan.io/transaction/999d1b29086066acee842f1404359a326bdc70e048a074684e0e020a35fe93af))
and reclaimed the ADA
([`4d0ea007…0690`](https://preprod.cardanoscan.io/transaction/4d0ea0078ae38efb28fc31a674c42de8dc66929d868003be8dc216dd056d0690)).

## How it works

Each user gets an account: a staking script (`account`) used as the stake part
of their address, while the payment part stays their own key. Spending ADA from
that address checks only the owner's key and never runs the script.

- **Owner control:** the owner can do anything with the account at any time —
  register, delegate stake or vote, withdraw rewards, close it, or recover ADA
  sent to the script by mistake. Owner actions never depend on Settings, so
  pausing or closing Settings cannot block leaving or withdrawing.
- **Operator limit:** the operator can only re-delegate stake to another pool
  in the group the owner chose, and never while the protocol is paused.
- **Shared settings:** the operator, pause flag, and pool groups live in a
  ContractsLibrary Settings UTxO. A change is proposed first and applied after
  a delay chosen when Settings is launched (`settings-init --delay <ms>`; at
  least one epoch on mainnet).
- **Withdrawal fee:** re-delegating is free; a fee goes to the treasury only on
  reward withdrawals. The rate is 5% by default, fixed when the account is
  opened, and capped at 10% by the script. The fee is rounded up to the next
  lovelace, and each fee payment is tagged with the account it belongs to, so
  one payment cannot be counted for two accounts. Withdrawing nothing owes
  nothing. Because Cardano enforces a minimum output value of about 1 ADA, a
  small withdrawal costs about 1 ADA in practice: at 5%, that is any withdrawal
  under about 20 ADA. Rewards left in the account stay staked, so waiting costs
  nothing.

See [spec/vigil.md](spec/vigil.md) for the exact rules and
[on-chain/validators/account.ak](on-chain/validators/account.ak) for the
validator.

## Security

- **What always holds:** nobody but the owner can move ADA from the account
  address or withdraw its rewards. Neither the operator key nor the admin key
  changes that, even if both are stolen.
- **Stolen operator key:** the thief can move stake only between pools already
  in the account's group until the admin replaces the operator or pauses
  Settings — both wait for the Settings delay, not immediately. Worst case is
  the gap between the best and worst pool in the group for affected epochs (or
  full rewards for those epochs if a listed pool turns hostile).
- **Stolen admin key:** after the Settings delay, the thief can appoint their
  own operator, put a hostile pool (e.g. 100% margin) in every group, and
  redirect future staking rewards until each owner leaves. Already-earned
  rewards and principal stay untouched. An owner cannot stay and opt out (the
  hostile operator can move them back), but can always leave: run `close`,
  which also pays out any rewards, then `reclaim` to move the ADA off the
  account address (delegation changes take about two epochs to settle).
- **Closing Settings:** the admin can close Settings at once with no delay,
  permanently ending automatic re-delegation for existing accounts with no
  funds lost.
- **Mainnet and operator limits:** mainnet needs a multisig or script admin and
  a delay of at least one epoch (`432,000,000` ms; the `settings-init` command
  refuses less on mainnet).
  The operator serves only accounts using its treasury, at least its minimum
  fee (5% default), and at least its stake floor (100 ADA default).

See the threat model in [spec/vigil.md](spec/vigil.md#threats).

## Status

Working today:

- On-chain `account` validator and `vigil/settings` reader, with Aiken unit
  tests covering owner control, operator pool-group and pause limits, fee
  rounding and tagging, script-credential owners, and Settings parsing.
- Off-chain TypeScript library (`vigil-off-chain`: `Account`,
  `ProtocolSettings`, `decideRebalance`, Koios, Blockfrost, and devnet simulator
  pool sources, label `84445` metadata encoding and on-chain account discovery,
  `runOperatorPass`, `devnet-setup`, and `devnet-service`) and CLI, with unit
  tests covering account derivation, reclaim, fee arithmetic, Settings encoding,
  pool sources, pool simulator, metadata, discovery, rebalance decisions, and
  operator passes.
- One-command local devnet (`just dev`) with 32 registered pools (four real
  block-producing pools), the operator service, and the web app.
- End-to-end tests: Yaci DevKit lifecycle integration test (`just test`),
  headless web app API devnet test (`just test-frontend-e2e`), and real Chromium
  Playwright browser E2E test (`just test-e2e`) covering the full flow including
  pool incidents, real staking rewards, exact 5% treasury fees, close, and
  reclaim.
- Web app (`frontend/`): React + Vite interface backed by `vigil-off-chain` and
  MeshJS CIP-30 `BrowserWallet`, working both against the local devnet and
  against the [Preprod deployment](#preprod-deployment) with a user-supplied
  Demeter, Blockfrost, or Koios provider, plus offline unit and DOM tests.

Not yet:

- Signing with a third-party browser wallet extension (Lace, Eternl, Typhon) has
  not been tried yet. The web app has been driven in real Chromium against the
  local devnet with the built-in devnet wallet (`just test-e2e`), and in
  headless Edge on preprod with an injected CIP-30 signing wallet.
- A reward withdrawal on preprod, where rewards take three to four five-day
  epochs to arrive. Both `just test` and `just test-e2e` verify real reward
  withdrawals and the 5% fee on the local devnet.

## Repository layout

- `on-chain/` — Aiken validator (`account`), Settings reader, and unit tests; produces `blueprint/plutus.json`.
- `off-chain/`: TypeScript library (`vigil-off-chain`), CLI, pool simulator, devnet service, and unit/integration tests.
- `frontend/`: React + Vite web app (`vigil-frontend`), offline unit/DOM tests, and Playwright browser E2E tests.
- `devnet/`: Yaci DevKit scripts, multi-pool producer launcher, `just dev` stack runner, and integration smoke test.
- `blueprint/` — Generated CIP-57 Plutus blueprint (`plutus.json`, gitignored).
- `spec/` — Protocol specification ([spec/vigil.md](spec/vigil.md)).
- `docs/` — Build and environment notes ([docs/FRICTION.md](docs/FRICTION.md)).
  - [docs/architecture.md](docs/architecture.md) — Component, lifecycle, sequence, and address diagrams.
  - [docs/adr/](docs/adr/) — Architecture decision records.

## Requirements and quick start

Tools:

- [just](https://just.systems)
- [Aiken](https://aiken-lang.org) `v1.1.24` (see `on-chain/aiken.toml`)
- Node.js `>= 22` and `npm` (see `off-chain/package.json`)
- [Yaci DevKit](https://devkit.yaci.xyz) (`yaci-devkit`): required for `just dev`, `just test-e2e`, `just test-frontend-e2e`, and `CARDANO_INIT_REQUIRE_DEVNET=1 just test` (skipped by plain `just test` when absent; see [docs/FRICTION.md](docs/FRICTION.md) for Linux arm64 Docker notes).

Commands from the repository root:

```bash
just dev                                   # run the full local devnet stack (32 pools, 4 block-producing, operator, web app)
just build                                 # build on-chain blueprint, off-chain library, and frontend
just test                                  # build the validators, then run on-chain, off-chain, frontend unit, and devnet tests
CARDANO_INIT_REQUIRE_DEVNET=1 just test    # fail instead of skipping if yaci-devkit is absent
just test-e2e                              # run the Playwright Chromium browser E2E test against the local devnet stack
just test-frontend-e2e                     # drive the web app's API against an ephemeral devnet
just frontend                              # build dependencies and serve the web app locally (auto-joins a running devnet, else preprod)
just clean                                 # remove build output and node_modules, stop the devnet, clear its keys in .env
```

Individual targets (`just build-on-chain`, `just test-on-chain`,
`just build-off-chain`, `just test-off-chain`, `just build-frontend`,
`just test-frontend`, `just test-integration`) can also be run directly.

Every pull request and every commit on `master` runs `just build`, `just test`
with the devnet required, `just test-frontend-e2e`, and `just test-e2e` on
x86-64 Linux with the stock Yaci DevKit CLI
([.github/workflows/ci.yml](.github/workflows/ci.yml)).

`just test-integration` starts an ephemeral Yaci DevKit devnet with 60-second
epochs (`--epoch-length 60`) so real staking rewards arrive, runs the devnet
smoke test and the off-chain lifecycle integration test, and tears the devnet
down. A full `CARDANO_INIT_REQUIRE_DEVNET=1 just test` run takes about five
minutes.

## Using the CLI on a devnet

1. Start a persistent local devnet (writes `INDEXER_URL`, `INDEXER_PORT`, and
   `YACI_ADMIN_URL` into the root [`.env`](.env)). It stays in the foreground,
   so use a second terminal for the CLI. It runs with Yaci's default epoch
   length, so rewards take far longer to arrive than in `just dev` or `just test`:

```bash
just -f devnet/Justfile dev
```

2. Copy `off-chain/.env.example` to `off-chain/.env.local` and set:

- `MNEMONIC` — space-separated seed words for a throwaway wallet (`settings-init`
  and `open` fund it from the devnet faucet automatically; not needed for
  read-only commands `provider-check` and `pools`).
- `VIGIL_TREASURY` — bech32 treasury address for reward withdrawal fees
  (required by `open` unless `--treasury <addr>` is passed).
- A public chain provider when `INDEXER_URL` is blank in `.env` (target network
  set by `CARDANO_NETWORK`: `preview`, `preprod`, or `mainnet`), chosen in order:
  `BLOCKFROST_PROJECT_ID`, `BLOCKFROST_URL`, `KOIOS_URL` / `KOIOS_TOKEN` (token
  optional, URL defaults to public Koios for the network), or `DEMETER_API_KEY`.

3. Run `just build` once, then the CLI recipes from the repository root in
   lifecycle order. On a plain single-node devnet, `<pool>` is its genesis stake
   pool: the `slot_leader` of the indexer's latest block (`blocks/latest`).

```bash
just -f off-chain/Justfile settings-init --delay 0              # launch Settings; saves off-chain/settings.json
just -f off-chain/Justfile settings-set --group core=<pool>     # propose and apply a Settings update
just -f off-chain/Justfile open core <pool>                     # register, delegate stake and vote, announce under label 84445; saves off-chain/account.json
just -f off-chain/Justfile deposit <lovelace>                   # send ADA from owner wallet to account base address
just -f off-chain/Justfile status                               # show blueprint, live Settings, and account state
just -f off-chain/Justfile rebalance <pool>                     # manual operator re-delegation within the account's group
just -f off-chain/Justfile withdraw                             # withdraw rewards and pay treasury fee (--allow-zero for 0)
just -f off-chain/Justfile close                                # withdraw remaining rewards and deregister for 2 ADA refund
just -f off-chain/Justfile reclaim                              # move base-address ADA back to owner wallet (or pass <lovelace>)
```

On a public network (Demeter, Blockfrost, or Koios), inspect pools and run the operator
service. The network comes from `CARDANO_NETWORK`, in the root `.env` or in the
shell, and the provider from `off-chain/.env.local` or the shell (see
`off-chain/.env.example`). A running devnet's `INDEXER_URL` in the root `.env`,
or a Blockfrost setting, wins over `KOIOS_URL`. To read the preprod deployment
with public Koios and no key, run this after `just build`; the copy replaces any
`off-chain/settings.json` you already have:

```bash
cp frontend/src/deployment.json off-chain/settings.json
CARDANO_NETWORK=preprod KOIOS_URL=https://preprod.koios.rest/api/v1 just -f off-chain/Justfile pools core
```

The commands:

```bash
just -f off-chain/Justfile provider-check <stake-address>       # check provider block, protocol parameters, and stake status
just -f off-chain/Justfile pools core                           # rank pools in a Settings group (or pass --pools <id,id,...>)
just -f off-chain/Justfile operator --dry-run                   # discover accounts and evaluate moves (--every <sec>, --accounts <file>, threshold flags)
```

With `--every <sec>` the operator keeps running: a pass that fails (a provider
error or timeout) is reported and the next one starts after the wait.

A partial `reclaim <lovelace>` needs some ADA in the owner wallet for the fee;
omitting `<lovelace>` reclaims everything and pays the fee from the reclaimed
funds.

Stop the persistent devnet and clear its connection keys in `.env` with
`just -f devnet/Justfile clean`.

## Web app

The web app in `frontend/` lets a user open a Vigil account, deposit ADA,
inspect the active pool group and rewards, withdraw rewards (showing the exact
Vigil fee and network fee before signing), move ADA back to their wallet, and
close the account.

To run the web app standalone against preprod (or to attach to an already
running local devnet):

```bash
just frontend
```

When the root `.env` sets `INDEXER_URL` (for example while a local devnet is
running), `just frontend` joins that devnet automatically and proxies its local
endpoints through Vite; local devnet always takes precedence over browser
storage and `VITE_*` variables.

When `INDEXER_URL` is blank, the app reads its network, Settings deployment,
treasury, and fee from `frontend/src/deployment.json` (Vigil's preprod
deployment) and connects through a CIP-30 wallet. Supply a Demeter API key, a
Blockfrost project id, or a Koios endpoint/token in the app's **Provider**
dialog (stored only in browser `localStorage`), or copy `frontend/.env.example`
to `frontend/.env.local` and set one of these variables (precedence when no
provider is saved in `localStorage`): `VITE_INDEXER_URL`,
`VITE_DEMETER_API_KEY`, `VITE_BLOCKFROST_PROJECT_ID`, `VITE_BLOCKFROST_URL`, or
`VITE_KOIOS_URL` / `VITE_KOIOS_TOKEN`. Any provider key set via `VITE_*` at
build time is baked into the built files and visible to every visitor; for
anything public, leave those unset and let each user enter their own key in the
Provider dialog.

Public Koios (`preprod.koios.rest`, `api.koios.rest`, `preview.koios.rest`)
currently omits the `Access-Control-Allow-Origin` header on data responses
(checked 10 Dec 2026), so browsers block direct requests to it. `just frontend`
proxies `/koios/<network>` through the local Vite server so Koios works out of
the box; a static deployment needs Demeter, Blockfrost, a Koios instance that
allows the origin, or its own proxy.

## Built with

- [cardano-init](https://github.com/input-output-hk/cardano-init) — project
  layout and component contract (`blueprint/plutus.json` and `.env`).
- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
  (beta) — on-chain `settings` datum reader and `authorization.is_authorized`
  from `input-output-hk/contracts-library-aiken`, plus the precompiled
  `settings_typed` validator and its off-chain builders (`launchParts`,
  `proposeParts`, `applyParts`) from `@contracts-library/meshjs` (not in
  `blueprint/plutus.json`). The library is pre-release and not audited: its
  behavior and script hashes may change between v0.x versions.
- [Aiken](https://aiken-lang.org) — Plutus V3 validator and unit tests.
- [MeshJS](https://meshjs.dev) — transaction building, wallets, and providers.
- [Yaci DevKit](https://devkit.yaci.xyz) — local devnet and Blockfrost-compatible indexer.

## Roadmap

- Pool lists that users define on chain.
- Control of Settings moving from a team key to a multisig and then a DAO.
- An opt-in vault mode: the payment part of the address is a script too, so staked ADA can also be supplied to lending or liquidity, on top of staking rewards.

## Team

Clark Alesna (solo).

## License

The source is public so it can be read and reviewed. It is not open source:
all rights are reserved, and no licence to use, copy, modify or deploy it is
granted. See [LICENSE](LICENSE). Third-party components keep their own licences.

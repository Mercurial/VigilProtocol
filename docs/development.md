# Development guide

Tasks first, each with the command to run and what you should see. For what
Vigil is, start with the [README](../README.md#try-it).

## Requirements

- [just](https://just.systems)
- [Aiken](https://aiken-lang.org) `v1.1.24` (see `on-chain/aiken.toml`)
- Node.js 22.12 or later on 22.x, or 24.x, and `npm`. The web app's tools
  don't support earlier 22.x releases; CI uses Node 22.
- [Yaci DevKit](https://devkit.yaci.xyz) (`yaci-devkit`), version 0.12.0 in CI
  (`npm install -g @bloxbean/yaci-devkit@0.12.0`), for `just dev`,
  `just test-e2e`, `just test-frontend-e2e` and
  `CARDANO_INIT_REQUIRE_DEVNET=1 just test`. Plain `just test` skips the devnet
  tests without it. For Linux arm64 Docker, see [FRICTION.md](FRICTION.md).
  On an Apple Silicon Mac, Yaci DevKit's node also needs Rosetta
  (`softwareupdate --install-rosetta`).
- Chromium for Playwright, for `just test-e2e` only. After `just build`, run
  `(cd frontend && npx playwright install --with-deps chromium)` once, or point
  `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` at an existing Chromium.

We've run the devnet on x86-64 Linux in CI, in a Linux arm64 container with
the [Docker shim](FRICTION.md) for Yaci DevKit, and natively on an Apple
Silicon Mac (macOS 27, with Rosetta).

## Run the local stack

```bash
just dev
```

Startup takes about four minutes and ends with
`Vigil is running at http://localhost:5173`. It starts:

- a Yaci DevKit devnet with 60-second epochs (`--block-time 2`,
  `activeSlotsCoeff = 0.5`, `securityParam = 5`);
- four real `cardano-node` block producers, `NORTH`, `TIDE`, `REEF` and `GULL`,
  with 1%, 3%, 8% and 20% margins, alongside Yaci's genesis node;
- 28 more registered pools, with no node behind them, and a Settings UTxO with
  three groups: `core` (16 pools), `solo` (8) and `green` (8);
- the devnet service (`vigil devnet-service`), which tracks real block counts
  for all 32 pools, serves simulated saturation and return estimates for the
  four producing pools, and runs the real operator pass every 15 seconds;
- the web app at `http://localhost:5173`.

Before it reports ready, it checks that all four producers have made blocks on
the same chain as `node-1` over two full epochs. Once an account is open, the
terminal prints a line for each account the operator checks and each move it
makes, and warns when a pass does not come back or an account cannot be read.

The [walk-through](#walk-through) takes about ten minutes.
It deposits 5,000 test ADA because larger deposits earn rewards big enough for
the 5% fee to clear the ledger's minimum output of about 1.15 ADA.

`Ctrl-C` stops everything and clears the temporary devnet files.

The app listens only on this machine. To reach it from elsewhere, for example
when `just dev` runs in a container, VM or remote host, run
`FRONTEND_HOST=0.0.0.0 just dev`. Anyone who can reach that port can then use
the app, its test wallet, the devnet faucet and the pool controls, so do this
only on a network you trust.

### Walk-through

About ten minutes:

1. Open `http://localhost:5173`, click **Launch app**, then **Connect wallet**
   and pick **Devnet wallet**. It funds itself with 10,000 test ADA.
2. Under **Open a Vigil account**, Pools shows **Automatic** and the app says
   your account would start in `NORTH`. Click **Open account**, check
   **Starts in** `NORTH`, and confirm. Click **Deposit ADA** and deposit
   `5000`.
3. Wait until **Rewards** shows at least 25 test ADA, usually three to four
   minutes (3 to 4 epochs); the 5% fee is then above the ledger minimum. Click
   **Withdraw**, check the 5% fee and the network fee, and confirm.
4. Open **Devnet tools**, pick `NORTH` and click **Stop blocks**. The operator
   checks every 15 seconds; on its next pass it submits a move to `TIDE` and
   records why. Once the move is confirmed on chain, **Activity** lists it.
5. On **Account**, click **Close account** to get the 2 ADA deposit back. Then
   click **Withdraw ADA** and confirm the exact amount (**Withdraw 5,000 ADA**
   in the test run).
6. Press `Ctrl-C` in the terminal to stop everything.

The transactions, fees, operator moves and rewards are real, and block counts
for all 32 registered pools come from the chain. Only four pools run a node
(`NORTH`, `TIDE`, `REEF`, `GULL`); the other 28 show **No blocks**, so Vigil's
usual `no_blocks` rule keeps stake off them. Saturation, return estimates and
the Devnet tools incidents are simulated for the four producing pools: **Stop
blocks** hides a pool's blocks from the last two epochs, and the node keeps
running. **Devnet tools** also tops up the test wallet with 10,000 test ADA.
The devnet operator waits 1 epoch, instead of 3, between moves for better
returns.

The first screenshot in the README is from a local browser run. After a
simulated no-block signal on NORTH, the operator moved the account to TIDE on
chain in epoch 11 (`68f6…d1f6`). The rewards shown were not withdrawn
in that run.

## Build and test

```bash
just build
just test
```

`just build` builds the on-chain blueprint, the off-chain library and the web
app. `just test` runs the on-chain, off-chain and web app unit tests and the
devnet tests. Without Yaci DevKit the devnet tests are skipped and `just test`
still passes; set `CARDANO_INIT_REQUIRE_DEVNET=1` to make it fail instead. With
the devnet required, a full run takes about five minutes.

The devnet tests (`just test-integration`) start a throwaway devnet with
60-second epochs (`--epoch-length 60`) so real staking rewards arrive, run the
devnet smoke test and the off-chain lifecycle test, and tear the devnet down.

The browser test, `just test-e2e`, drives the whole flow in real Chromium: pool
incidents, real staking rewards, the exact 5% treasury fee, closing and
reclaiming. It starts the full local stack first, so install Chromium
beforehand (see [Requirements](#requirements)); without it, Playwright stops
with "No Chromium binary found for Playwright".

Every pull request and every commit on `master` runs `just build`, `just test`
with the devnet required, `just test-frontend-e2e` and `just test-e2e` on
x86-64 Linux with the stock Yaci DevKit CLI
([.github/workflows/ci.yml](../.github/workflows/ci.yml)).

All commands, from the repository root:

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

After `just build`, you can run individual steps: `just build-on-chain`,
`just test-on-chain`, `just build-off-chain`, `just test-off-chain`,
`just build-frontend`, `just test-frontend` and `just test-integration`.
The frontend needs `off-chain/dist`, and the integration suite can skip the
account lifecycle test without a bundled blueprint.

## Run the web app against preprod

```bash
cp frontend/.env.example frontend/.env.local   # then set one provider variable
just frontend
```

With no devnet running, the app reads the network, Settings, treasury and fee
from `frontend/src/deployment.json` (the preprod deployment) and connects
through a CIP-30 wallet. If you skip `.env.local`, paste a Demeter API key in
the app, or open **Other providers** for a Blockfrost project ID or Koios (the
public tier needs no token). Your choice is saved only in the browser's
`localStorage`.

`VITE_INDEXER_URL` takes precedence. If unset, `just frontend` automatically
joins a devnet only when `INDEXER_URL` (from the shell or the root `.env`)
points to a loopback address. Vite proxies that devnet's endpoints. Either
indexer takes precedence over saved and public providers.

With no indexer, the app uses the provider saved in the browser. If none is
saved, the first variable set wins: `VITE_DEMETER_API_KEY`,
`VITE_BLOCKFROST_PROJECT_ID`, `VITE_BLOCKFROST_URL`, then `VITE_KOIOS_URL` /
`VITE_KOIOS_TOKEN`.

A key set in a `VITE_*` variable is built into the files and visible to every
visitor. For anything public, leave them unset and let each user enter their
own key.

### Preprod accounts

The 1-hour delay is a parameter of the Settings script, fixed at launch and
recorded in `frontend/src/deployment.json`; it is not stored in the Settings
datum.

Group `core` holds twelve preprod pools. Ten pass Vigil's checks. Two are
listed to show what Vigil reacts to: ADACT has made no blocks since epoch 324,
and RUST1 is above the 90% saturation limit.

The account was opened on ADACT on purpose, before Automatic opening existed.
The operator's next pass moved it to GRADA, the best eligible pool, and wrote
the reason on chain under metadata label `84445`: code `no_blocks`, with no
blocks in either of the last two epochs. The pass after that left it in place.

No reward withdrawal has been made on preprod yet, where rewards take three
to four five-day epochs to arrive; the devnet tests withdraw real rewards.

An earlier preprod account, opened before the validator checked the Settings
address itself, went through the rest of the lifecycle:

| Step | Transaction |
|---|---|
| The operator moved it | [`61e28161…2473`](https://preprod.cardanoscan.io/transaction/61e28161b6641c1d5ffccf8f148c62ae58361e588649bd9755a837ce79d72473) |
| Its owner closed it | [`999d1b29…93af`](https://preprod.cardanoscan.io/transaction/999d1b29086066acee842f1404359a326bdc70e048a074684e0e020a35fe93af) |
| Its owner reclaimed the ADA | [`4d0ea007…0690`](https://preprod.cardanoscan.io/transaction/4d0ea0078ae38efb28fc31a674c42de8dc66929d868003be8dc216dd056d0690) |

## Drive an account from the CLI on a devnet

The web app chooses the group and the starting pool for you. The CLI takes both
explicitly, which suits developers and operators.

1. Start a devnet that stays up. It runs in the foreground, so use a second
   terminal for the CLI. It writes `INDEXER_URL`, `INDEXER_PORT` and
   `YACI_ADMIN_URL` into the root `.env`. It uses Yaci's default epoch length,
   so rewards take far longer than in `just dev` or `just test`.

   ```bash
   just -f devnet/Justfile dev
   ```

2. Copy `off-chain/.env.example` to `off-chain/.env.local` and set:
   - `MNEMONIC`: seed words for a throwaway wallet. `settings-init` and `open`
     fund it from the devnet faucet. The read-only `provider-check` and `pools`
     don't need it.
   - `VIGIL_TREASURY`: the bech32 address that receives withdrawal fees
     (`open` needs it unless you pass `--treasury <addr>`).
   - A public chain provider, used when `INDEXER_URL` in `.env` is blank. The
     network comes from `CARDANO_NETWORK` (`preview`, `preprod` or `mainnet`).
     The first one set wins: `BLOCKFROST_PROJECT_ID`, `BLOCKFROST_URL`,
     `KOIOS_URL` / `KOIOS_TOKEN` (the token is optional and the URL defaults
     to public Koios), then `DEMETER_API_KEY`.

3. Run `just build` once, then the CLI from the repository root, in lifecycle
   order. On a plain single-node devnet, `<pool>` is the genesis pool: the
   `slot_leader` of the indexer's latest block (`blocks/latest`).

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

A partial `reclaim <lovelace>` needs some ADA in the owner wallet for the fee.
Without `<lovelace>` it reclaims everything and pays the fee from that.

Stop the devnet and clear its keys in `.env` with
`just -f devnet/Justfile clean`.

## Read preprod pools

The read-only commands need a chain provider but no wallet. The network comes
from `CARDANO_NETWORK`, in the root `.env` or the shell, and the provider from
`off-chain/.env.local` or the shell (see `off-chain/.env.example`). A running
devnet's `INDEXER_URL`, or a Blockfrost setting, wins over `KOIOS_URL`.

To read the preprod deployment with public Koios and no key, run this after
`just build`. The copy replaces any `off-chain/settings.json` you already have.
The variables set inline apply only to that one command.

```bash
cp frontend/src/deployment.json off-chain/settings.json
CARDANO_NETWORK=preprod KOIOS_URL=https://preprod.koios.rest/api/v1 just -f off-chain/Justfile pools core
```

With the network and provider set in `.env` files instead, these work too:

```bash
just -f off-chain/Justfile provider-check <stake-address>       # check provider block, protocol parameters, and stake status
just -f off-chain/Justfile pools core                           # rank pools in a Settings group (or pass --pools <id,id,...>)
```

## Run the operator

The operator needs more than a provider, even with `--dry-run`: a `MNEMONIC`
for the operator wallet, a treasury (`--treasury <addr>` or `VIGIL_TREASURY`),
and a Koios or Blockfrost provider for pool metrics. If the wallet is not the
operator named in Settings, the pass reports the wrong operator and evaluates
no accounts. So run it against a Settings deployment you launched yourself on a
public testnet, with `settings-init` as in
[the devnet steps](#drive-an-account-from-the-cli-on-a-devnet), not against the
public preprod one. (`just dev` runs its own operator on the devnet.)

```bash
just -f off-chain/Justfile operator --dry-run                   # discover accounts and evaluate moves (--every <sec>, --accounts <file>, threshold flags)
```

With `--every <sec>` the operator keeps running. A failed pass (a provider
error or timeout) is reported, and the next starts after the wait. The operator
serves only accounts that pay its treasury, at least its minimum fee (5% by
default) and hold at least its stake floor (100 ADA by default); it reports the
others as skipped (`other treasury`, `fee below minimum` or
`stake below minimum`). Without `--dry-run`, its wallet pays the network fee
for every move.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `just test` passes but runs no devnet tests | Yaci DevKit is not installed, so they were skipped. Install it, or run `CARDANO_INIT_REQUIRE_DEVNET=1 just test` to fail instead. |
| Local indexer stalled or unreachable | Run `just devnet-recover-store` from the repository root in another terminal. It restarts only the indexer and assumes the default ports. |
| Yaci DevKit won't run on Linux arm64 | See the Docker workaround in [FRICTION.md](FRICTION.md). |
| The app shows **Connect to preprod** | No provider is set. Paste a Demeter API key and click **Connect**, open **Other providers**, or set a variable in `frontend/.env.local`. |
| Koios works with `just frontend` but not from a static deployment | Public Koios omits `Access-Control-Allow-Origin` on data responses (checked 10 Dec 2026), so browsers block direct requests. `just frontend` proxies `/koios/<network>` through Vite. A static deployment needs Demeter, Blockfrost, a Koios instance that allows the origin, or its own proxy. |
| The app or CLI talks to a devnet when you expected preprod | The root `.env` still sets `INDEXER_URL`. Run `just -f devnet/Justfile clean`. |
| You can't open the app from another machine | It listens only on localhost. Use `FRONTEND_HOST=0.0.0.0 just dev` on a trusted network. |
| The fee on a small withdrawal is more than 5% | The fee output must hold the ledger minimum of about 1.15 ADA. Withdraw larger amounts. |
| Rewards never seem to arrive with `just -f devnet/Justfile dev` | That devnet uses Yaci's default epoch length. Use `just dev` or `just test` for 60-second epochs. |
| The operator skips an account | It doesn't pay the operator's treasury, its fee is below the minimum, or its stake is below the floor. |

## Reference

### Layout

- `on-chain/`: the Aiken `account` validator, the Settings reader and their
  unit tests. Builds `blueprint/plutus.json` (generated, not committed).
- `off-chain/`: the TypeScript library (`vigil-off-chain`), the CLI, the pool
  simulator, the devnet service, and unit and integration tests.
- `frontend/`: the React and Vite web app (`vigil-frontend`), with unit, DOM
  and Playwright browser tests.
- `devnet/`: Yaci DevKit scripts, the launcher for the extra block producers,
  the `just dev` runner and a smoke test.
- `spec/`: the [protocol specification](../spec/vigil.pdf), its
  [Typst source](../spec/vigil.typ) and [build instructions](../spec/README.md).
- `docs/`: the [architecture](architecture.md), the
  [decision records](adr/) and the [friction log](FRICTION.md).

### How the generated path fits together

The project began as `cardano-init` 0.6.1 output (root commit `fcbf173`,
`--contracts-library --devnet yaci`), and its build and test path is still the
one in use. `just build` runs `aiken build` in `on-chain/` and copies
`plutus.json` to `blueprint/plutus.json`. The off-chain build bundles that into
`off-chain/src/blueprint.generated.ts`, from which `account.ts` loads the
`account` validator, and the web app uses the off-chain package
(`vigil-off-chain`). The Settings script is not in the blueprint: it comes
precompiled, with its launch, propose and apply builders, from
`@contracts-library/meshjs`. Under `CARDANO_INIT_REQUIRE_DEVNET=1 just test`,
`off-chain/src/account.integration.test.ts` runs the account lifecycle on a
devnet, including the pause check described in
[ADR 0008](adr/0008-devnet-testing-strategy.md).

Run `just build` once before any standalone `just -f off-chain/Justfile …`
command. Those recipes call `tsx` directly, so on a fresh checkout they fail
with `ERR_MODULE_NOT_FOUND` until the generated blueprint module exists.

A local endpoint wins everywhere: while a devnet runs, `INDEXER_URL` in the root
`.env` points the CLI and `just frontend` at it. Otherwise the browser uses the
preprod deployment in `frontend/src/deployment.json`, while the CLI uses
`CARDANO_NETWORK`, which the generated root `.env` sets to `preview`. Set
`CARDANO_NETWORK=preprod` in the shell to use the CLI on preprod.

### Built with

- [cardano-init](https://github.com/input-output-hk/cardano-init): the project
  layout and the component contract (`blueprint/plutus.json` and `.env`).
- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
  (beta): the on-chain `settings` datum reader and
  `authorization.is_authorized` from `input-output-hk/contracts-library-aiken`,
  and the precompiled `settings_typed` validator with its off-chain builders
  (`launchParts`, `proposeParts`, `applyParts`) from
  `@contracts-library/meshjs`, which are not in `blueprint/plutus.json`. The
  library is pre-release and unaudited; its behaviour and script hashes may
  change between v0.x versions.
- [Aiken](https://aiken-lang.org): the Plutus V3 validator and its unit tests.
- [MeshJS](https://meshjs.dev): transaction building, wallets and providers.
- [Yaci DevKit](https://devkit.yaci.xyz): the local devnet and its
  Blockfrost-compatible indexer.

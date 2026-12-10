# Vigil

Vigil is a non-custodial stake delegation manager for Cardano. Delegators pick
a pool and forget it; pools retire, fill up, or stop making blocks, and the
stake keeps earning less or nothing. Vigil keeps a user's stake on a healthy
pool without ever taking control of their ADA or rewards.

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
  `ProtocolSettings`, `decideRebalance`, Koios and Blockfrost pool metrics
  fetchers, label `84445` metadata encoding and on-chain account discovery, and
  `runOperatorPass`) and CLI, with unit tests covering account derivation,
  reclaim, fee arithmetic, Settings encoding, pool sources, metadata,
  discovery, rebalance decisions, and operator passes.
- End-to-end Yaci DevKit integration test covering Settings launch, account
  open with label `84445` announcement, on-chain discovery, deposit, operator
  rebalance, rejected unauthorized operator actions, pause and unpause, real
  staking reward accrual, reward withdrawal with the tagged treasury fee,
  registering a second pool and an operator pass moving the account with reason
  metadata, account close with 2 ADA deposit refund, and partial and full
  deposit reclaim.
- Web app (`frontend/`): React + Vite interface backed by `vigil-off-chain` and
  MeshJS CIP-30 `BrowserWallet`, with live mode (user-supplied Blockfrost or
  Koios provider) and demo mode (`/app?demo`), offline unit tests, and a
  separate devnet live-mode end-to-end test (`just test-frontend-e2e`).
- Preprod deployment: Settings policy
  `827c819522336bb92eb1850aedcb9f885618b687405ac9cd6fc36b5d`, a group of twelve
  preprod pools, and an operator that has moved a demo account off a pool that
  stopped making blocks. The web app's live mode reads this deployment.

Not yet:

- Signing in the web app with a wallet extension has not been tried; the
  devnet end-to-end test signs with a key wallet.
- A reward withdrawal on preprod, where rewards take two to three five-day
  epochs to arrive. The devnet test covers withdrawal and its fee.

## Repository layout

- `on-chain/` — Aiken validator (`account`), Settings reader, and unit tests; produces `blueprint/plutus.json`.
- `off-chain/` — TypeScript library (`vigil-off-chain`), CLI, and unit/integration tests.
- `frontend/` — React + Vite web app (`vigil-frontend`) backed by `vigil-off-chain` and CIP-30 wallets.
- `devnet/` — Yaci DevKit runner and integration smoke test.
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
- [Yaci DevKit](https://devkit.yaci.xyz) (`yaci-devkit`) — optional for `just test` (skips when absent), required when `CARDANO_INIT_REQUIRE_DEVNET=1` is set (see [docs/FRICTION.md](docs/FRICTION.md) for Linux arm64 Docker notes).

Build and test from the repository root:

```bash
just build                                 # build on-chain blueprint, off-chain library, and frontend
just test                                  # build the validators, then run on-chain, off-chain, frontend unit, and devnet tests
CARDANO_INIT_REQUIRE_DEVNET=1 just test    # fail instead of skipping if yaci-devkit is absent
just frontend                              # build dependencies and serve the web app locally
just test-frontend-e2e                     # drive the web app's live API against an ephemeral devnet
just clean                                 # remove build output and node_modules, stop the devnet, clear its keys in .env
```

Individual targets (`just build-on-chain`, `just test-on-chain`,
`just build-off-chain`, `just test-off-chain`, `just build-frontend`,
`just test-frontend`, `just test-integration`) can also be run directly.

`just test-integration` starts an ephemeral Yaci DevKit devnet with 60-second
epochs (`--epoch-length 60`) so real staking rewards arrive, runs the devnet
smoke test and the off-chain lifecycle integration test, and tears the devnet
down. A full `CARDANO_INIT_REQUIRE_DEVNET=1 just test` run takes about five
minutes.

## Using the CLI on a devnet

1. Start a persistent local devnet (writes `INDEXER_URL`, `INDEXER_PORT`, and
   `YACI_ADMIN_URL` into the root [`.env`](.env)). It stays in the foreground,
   so use a second terminal for the CLI. It runs with Yaci's default epoch
   length, so rewards take far longer to arrive than in the test:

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
   lifecycle order. On a devnet, `<pool>` is its only stake pool: the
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

On a public network (Koios or Blockfrost; Yaci DevKit has no stake-pool metrics
endpoints), inspect pools and run the operator service:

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

The web app in `frontend/` lets a user connect a CIP-30 Cardano wallet to open a
Vigil account, deposit ADA, inspect the active pool group and rewards, withdraw
rewards (showing the exact Vigil fee and network fee before signing), move ADA
back to their wallet, and close the account.

Start it locally from a fresh clone:

```bash
just frontend
```

Live mode is the default and reads its network, Settings deployment, treasury,
and fee from `frontend/src/deployment.json`, which holds Vigil's preprod deployment.
Supply a Blockfrost project id or Koios endpoint/token in the app's **Provider**
dialog (stored only in browser `localStorage`), or copy `frontend/.env.example`
to `frontend/.env.local` and set `VITE_BLOCKFROST_PROJECT_ID`,
`VITE_BLOCKFROST_URL`, `VITE_KOIOS_URL`, `VITE_KOIOS_TOKEN`, or
`VITE_INDEXER_URL` (for a local devnet).

Public Koios (`preprod.koios.rest`, `api.koios.rest`, `preview.koios.rest`)
currently omits the `Access-Control-Allow-Origin` header on data responses
(checked 10 Dec 2026), so browsers block direct requests to it. `just frontend`
proxies `/koios/<network>` through the local Vite server so Koios works out of
the box; a static deployment needs Blockfrost, a Koios instance that allows the
origin, or its own proxy.

To explore the interface with sample data and a scenario switcher — without a
wallet, provider key, or deployment — open `/app?demo` or follow the **Demo**
link from the landing page.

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
- A liquidity layer on top of managed stake.

## Team

Clark Alesna (solo).

## License

The source is public so it can be read and reviewed. It is not open source:
all rights are reserved, and no licence to use, copy, modify or deploy it is
granted. See [LICENSE](LICENSE). Third-party components keep their own licences.

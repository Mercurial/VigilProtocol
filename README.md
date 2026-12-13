# Vigil

Vigil is a stake optimizer and load balancer for Cardano. It watches your
staking pool and can move your stake when the pool stops making blocks or gets
too full. It can never spend your ADA.

Vigil is unaudited and runs on the Cardano preprod testnet.

[![Vigil in two minutes: the problem, the product and a live run on a local network](docs/img/film.png)](docs/video/vigil.mp4)

*Two-minute film: the problem, then a real run on the local devnet. Also
[on X](https://x.com/clarkalesna/status/2132128221495763352).*

## The problem

Cardano is secured by stake. The ADA you delegate helps decide which staking
pools make blocks.

Stake left on a pool that has stopped making blocks earns no rewards and does
nothing for the network. Too much stake in too few pools makes the network
weaker.

It happens. One pool on Cardano mainnet made no blocks for 305 days, from
February to December 2026, and more than 3 million ADA was still delegated to
it ([Koios pool history](https://api.koios.rest/api/v1/pool_history?_pool_bech32=pool1j6490a90qefvsqxdurf99z9ld50rtthaz9ms6c8xh78s52veuq2&epoch_no=gte.611&epoch_no=lte.671&order=epoch_no.asc&select=epoch_no,block_cnt,active_stake)). Moving that stake
needed each holder to notice, pick a new pool and sign again.

![The Vigil web app on a local devnet in epoch 15: 5,000 test ADA staked with TIDE, 64.011280 ADA of rewards available (60.810716 ADA after the 5% Vigil fee), and the operator's move from NORTH to TIDE in epoch 11 under Recent activity](docs/img/overview.png)

For a short overview, see the [pitch deck](docs/pitch/vigil-pitch.pdf).

## How it works

1. You open a Vigil account and send ADA to its address. Only your key can
   spend from it.
2. Your stake starts on the best eligible pool in your pool group, ranked by
   estimated return.
3. An operator service keeps checking that pool. If it stops making blocks, is
   retiring or gets too full, or another pool in the group reports a materially
   better return, the operator can move your delegation. You don't sign again,
   and each move is recorded on chain with its reason.
4. You withdraw rewards when you like, paying Vigil's fee (5% by default), and
   you can leave without anyone's approval.

"Too full" is the load-balancing rule: a pool at 90% of saturation or more is
not eligible. Vigil does not split your stake across pools.

## Try it

You need [just](https://just.systems), [Aiken](https://aiken-lang.org)
`v1.1.24` and Node.js 22.12 or later on 22.x, or 24.x, with `npm`.
On an Apple Silicon Mac, Yaci DevKit's node also needs Rosetta
(`softwareupdate --install-rosetta`). From the repository root:

```bash
npm install -g @bloxbean/yaci-devkit@0.12.0
just dev
```

After about four minutes the terminal prints
`Vigil is running at http://localhost:5173`. Everything runs on your machine: a
private chain with 60-second epochs, test ADA and a built-in test wallet, so
you need no wallet extension and no provider key.

`just dev` is the quickest way to see the whole flow, rewards included. On
preprod the same steps take days, because epochs there last five days.

### Walk-through

About ten minutes, in the app at `http://localhost:5173`:

1. Connect the **Devnet wallet**, open an account on **Automatic** (it starts
   in `NORTH`) and deposit `5000` test ADA.
2. Wait three to four minutes, until **Rewards** shows at least 25 test ADA,
   then withdraw and check the 5% fee.
3. Open **Devnet tools**, the tab on the right edge of the app, pick `NORTH`
   and click **Stop blocks**. The operator checks every 15 seconds, moves the
   account to `TIDE` and records why under **Activity**.
4. Close the account and withdraw your ADA.

**Devnet tools** is the admin panel for the local network, shown only on the
devnet. It can stop a pool's blocks, retire it, saturate it or reset it, and
top up the test wallet, so you can trigger a move on demand instead of waiting
for a real incident.

The transactions, fees, operator moves and rewards are real. Saturation, return
estimates and the **Stop blocks** incident are simulated.
[Full steps and what is simulated](docs/development.md#walk-through).

### On preprod

With no local devnet running:

```bash
just frontend
```

In the app, paste a Demeter API key, or open **Other providers** for a
Blockfrost project ID or Koios (the public tier needs no token). Then connect a
CIP-30 wallet on preprod.
[Configuration](docs/development.md#run-the-web-app-against-preprod).

## Who controls what

| Action | Who |
|---|---|
| Spend the ADA at your account address | Only you |
| Withdraw rewards | Only you, paying Vigil's fee |
| Delegate to any pool, delegate your vote, close the account | Only you |
| Move your delegation to a pool in your account's group | You, or the operator while Vigil is not paused |
| Change the operator, pause Vigil, or change which pools a group contains | The admin, after a delay (1 hour on preprod) |

Your account's group identifier is fixed in its script; the pools in that
group are not, and the admin can change them after the delay. Nobody else can
move your ADA or withdraw your rewards, even with the operator and admin keys.
There is no personal pause: if you delegate outside your group, the operator
can move you back. To stop automation, close the account.

## How pools are chosen

New accounts open on Automatic: the best eligible pool, by estimated return, in
the default group, `core`. Where Settings has more than one group you can pick
another before signing (preprod has only `core`). Changing group later means
closing the account and opening a new one.

The operator can move an account to the best eligible pool in its group when
the current pool:

- has retired or announced retirement
- is at or above 90% saturation
- misses its pledge
- reports invalid metrics
- has no blocks in either of the two latest reported epochs

The exact rules are in the [spec](spec/vigil.pdf), section 14, Operator policy.

## Fees

| | |
|---|---|
| When | Only when you withdraw rewards, including on close |
| Rate | 5% by default, fixed when you open the account; the validator caps it at 10% |
| Deposits and moves | No Vigil fee |
| Network fees | You pay for your own transactions; the operator pays for its moves |
| Example | On 64.011280 ADA of rewards the fee is 3.200564 ADA, leaving 60.810716 ADA before network fees |
| Small withdrawals | A positive fee must be paid in an output of at least about 1.15 ADA, the ledger minimum, so you pay more than 5% below about 23 ADA of rewards and more than 10% below about 11.5 ADA |

A zero fee needs no output. See section 12.5, Fee formula, in the
[spec](spec/vigil.pdf).

## Leaving

Close the account, then move your ADA back to your wallet. Closing pays out
any remaining rewards (less the fee) and returns the 2 ADA deposit.

It needs only your signature, even while Vigil is paused
([spec](spec/vigil.pdf), section 15, Owner exit).

## Limits

- No move is guaranteed: the operator must be running and serving your
  account (on preprod, at least 100 ADA and a 5% fee), Vigil not paused, and
  another pool eligible.
- The operator can choose badly within your group, or act on stale data.
- A stolen operator key can only move stake within your group. A stolen admin
  key can, after the delay, point future rewards at a hostile pool until you
  leave. Neither can touch your ADA or rewards already earned
  ([spec](spec/vigil.pdf), section 19.1, If a key is stolen).
- Third-party wallet extensions (Lace, Eternl, Typhon) are untested.
- No reward withdrawal has been made on preprod yet; the devnet tests withdraw
  real rewards.

## Preprod deployment

The validators are live on the Cardano preprod testnet, and an operator
service checks the accounts every 15 minutes.

| | |
|---|---|
| Settings policy ID | `827c819522336bb92eb1850aedcb9f885618b687405ac9cd6fc36b5d` |
| Settings token name | `73657474696e6773` (`settings`) |
| Settings script address | `addr_test1wzp8eqv4ygekhwfwkxzs4mwtn7y9vx9ksaq94jwddlpkkhgaa90ap` |
| Delay before a Settings change applies | 1 hour |
| Settings launch | [`64176f27…5643`](https://preprod.cardanoscan.io/transaction/64176f272a25c31f95d0df63eeab3468fe51a1aad3e135e312f68c8df8be5643) |
| Operator key hash | `3934da6ce47079b8d8cf180531dbc54014b833c85537f00aa65d6c76` |
| Fee treasury | `addr_test1qp9lthpv0yccg0sq8gnrgvpzvwdxwmpk89u08tptqkpa6x03tn3hwqp67ehht9t58sv8zul0k789j95nhyvqedm0tv6qluxvd4` |

Each account is its own script: the `account` validator applied to the owner's
parameters. The live preprod account:

| | |
|---|---|
| Account script hash (its stake credential) | `b4550ebfced9cb8e1f76530dad6e62326ed0839208735f73285cc785` |
| Account address | `addr_test1yzydt3akmzjt5skyax2t9yjscv4ug83z9jlzwgzudq7wkwd5258tlnkeew8p7ajnpkkkuc3jdmgg8ysgwd0hx2zuc7zs774uct` |
| Reward address | `stake_test17z692r4lemvuhrslwefsmttwvgexa5yrjgy8xhmn9pwv0pgfp8t4y` |
| Opened, delegated to ADACT | [`08fa05d8…3a23`](https://preprod.cardanoscan.io/transaction/08fa05d832c561ecd571cddeef02e60928afe5c6261047ac28b9f7ee18c43a23) |
| Deposit of 1,000 tADA | [`a083f64b…1bd8`](https://preprod.cardanoscan.io/transaction/a083f64ba844455320aa5595435ae8115930d934cc5dbd5f4b80bd899bad1bd8) |
| Operator moved it to GRADA | [`091b25c5…c55e`](https://preprod.cardanoscan.io/transaction/091b25c5236afe883113bfd47a15b62342879af9f497cda2154fc8e7f936c55e) |

Earlier preprod accounts and their transactions are in the
[development guide](docs/development.md#preprod-accounts).

![The Vigil web app on preprod: 1,000 test ADA on GRADA after the operator's move from ADACT](docs/img/overview-preprod.png)

## For developers

The project was generated with
[cardano-init](https://github.com/input-output-hk/cardano-init), and the
Settings contract comes from
[ContractsLibrary](https://github.com/input-output-hk/contracts-library).
Each account is a staking script used as the stake part of the owner's
address; spending from that address checks only the owner's key. The operator,
the pause flag and the pool groups live in one shared ContractsLibrary
Settings UTxO.

| Command | What it does |
|---|---|
| `just build` | Builds everything |
| `just test` | Runs the unit and integration tests, including the devnet lifecycle when Yaci DevKit is installed |
| `just test-e2e` | Runs the browser end-to-end tests |

More: the [spec](spec/vigil.pdf), [architecture](docs/architecture.md),
[development guide](docs/development.md), [decision records](docs/adr/) and
[friction log](docs/FRICTION.md).

## Roadmap

- Pool lists that users define on chain.
- Control of Settings moving from a team key to a multisig, then a DAO.
- An opt-in vault: the payment part of the address is a script too, so ADA in
  it could also be lent or supplied as liquidity.

## Team

Clark Alesna (solo).

## License

The source is public to read and review, but it is not open source: all
rights are reserved, and no licence to use, copy, modify or deploy it is
granted, except that you may build and run it locally to review or evaluate it.
See [LICENSE](LICENSE). Third-party components keep their own licences.

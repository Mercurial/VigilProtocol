# Vigil

Vigil can move your Cardano stake off a pool that stops earning, while only
your key can spend your ADA.

By default, a new account starts on the best eligible pool, by estimated
return, in Vigil's default group. After that, an operator checks your pool on
each pass and moves your delegation, without asking you to sign, when the pool
has a health problem (no blocks reported, retiring, too full) or another pool
in your group reports a materially better return. Each move by the operator
service is recorded on chain with its reason.
Vigil is unaudited and runs on the Cardano preprod testnet.

![The Vigil web app on a local devnet in epoch 15: 5,000 test ADA staked with TIDE, 64.011280 ADA of rewards available (60.810716 ADA after the 5% Vigil fee), and the operator's move from NORTH to TIDE in epoch 11 under Recent activity](docs/img/overview.png)

*A local browser run. Automatic opened the account on NORTH with 5,000 test
ADA. After a simulated no-block signal on NORTH, the operator
moved it to TIDE on chain in epoch 11 (`68f6…d1f6`). By epoch 15, 64.011280 ADA
of rewards are available; withdrawing them would cost a 3.200564 ADA Vigil fee
and leave 60.810716 ADA before network fees. They were not withdrawn in this
run.*

For a short overview, see the [pitch deck](docs/pitch/vigil-pitch.pdf).

## Try it

You need [just](https://just.systems), [Aiken](https://aiken-lang.org)
`v1.1.24` and Node.js 22.12 or later on 22.x, or 24.x, with `npm`.
We've run the devnet on x86-64 Linux in CI and in a Linux arm64
container with the [Docker shim](docs/FRICTION.md) for Yaci DevKit. From
the repository root:

```bash
npm install -g @bloxbean/yaci-devkit@0.12.0
just dev
```

After about four minutes the terminal prints
`Vigil is running at http://localhost:5173`. Everything runs on your machine: a
private chain with 60-second epochs, test ADA and a built-in test wallet, so
you need no wallet extension and no provider key.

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
returns. [More](docs/development.md#run-the-local-stack).

## Run the web app on preprod

With no local devnet running:

```bash
just frontend
```

Whoever runs the app supplies a chain provider: a Demeter API key, a
Blockfrost project ID, or Koios (the public tier needs no token). Enter it
under **Choose provider** (saved only in that browser), or copy
`frontend/.env.example` to `frontend/.env.local` and set one of its variables,
such as `VITE_DEMETER_API_KEY`. Then connect a CIP-30 wallet on preprod. If a local devnet is running, `just frontend` joins it instead
([configuration](docs/development.md#run-the-web-app-against-preprod)).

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
move your ADA or withdraw your rewards, even with the operator and admin keys. There is no
personal pause: if you delegate outside your group, the operator can move you
back. To stop automation, close the account.

## How pools are chosen

Preprod Settings has only `core` (checked 11 December 2026), so the app there
shows no picker; the local devnet has three groups. When Settings has more than
one group, you can open **Choose a pool group** before signing and pick another
named group, which need not be a subset of the default one; **Back to
Automatic** returns to the default. Without a `core` group there is no
Automatic option: a single group is shown by its name, and with several you
must choose one. If no pool in the chosen group is eligible, the app won't open
the account.

Changing group later means closing the account, withdrawing the ADA left at its
address, then opening and funding a new one, each a transaction you review; the
Account page lists these steps under **Change pool group**. Existing accounts
keep their group.

The operator moves an account to the best eligible pool in its group when the
current pool has retired or announced retirement, is at or above 90%
saturation, misses its pledge, reports invalid metrics, or has no blocks in
either of the two latest reported epochs. It also moves a healthy account when
another pool's mean return over the latest 5 reported epochs is more than 5%
higher (any higher return, if the current pool's is zero or below), at most once
every 3 epochs.

No move is guaranteed: the operator must be running and serve your account
(on preprod, accounts paying Vigil's treasury at least 5% with at least 100
ADA), Vigil must not be paused, and another pool must be eligible. Reported
epochs come from a public indexer and may be behind, so a healthy pool can
look stopped. See the [operator policy](spec/vigil.md#operator-policy).

## Fees

Vigil takes a fee only when you withdraw rewards: 5% by default, fixed when you
open the account. The validator caps the rate at 10%. Deposits and moves carry
no Vigil fee. You pay the network fee for your own transactions; the operator
pays it for its moves. On 64.011280 ADA of rewards, for example, the fee is
3.200564 ADA, leaving 60.810716 ADA before network fees.

A positive fee must be paid in an output of at least about 1.15 ADA, the ledger
minimum, so on small withdrawals you pay a larger share: more than 5% below
about 23 ADA of rewards, and more than 10% below about 11.5 ADA. A zero fee
needs no output ([fee formula](spec/vigil.md#fee-formula)).

## Leaving

Close the account, which withdraws any remaining rewards (paying the fee),
deregisters it and returns its 2 ADA deposit. Then move the ADA from the account
address to your wallet. Closing with only a few lovelace of rewards still pays
the minimum fee output of about 1.15 ADA.

On chain, leaving needs only your signature: neither the operator nor the admin
has to approve, even while Vigil is paused or after Settings is closed. The web
app, though, finds your account through the live Settings and its current group
names. If Settings is closed or your group is removed, the app may not find it.
You can still leave with any client that knows the account's original
parameters (owner, Settings NFT, group, fee and treasury) and can sign for your
key ([owner exit](spec/vigil.md#owner-exit)).

## Limits

- The operator can choose badly within your group, or react to stale data
  about a healthy pool.
- A stolen operator key can only move stake within your group. A stolen admin
  key can, after the delay, redirect future rewards to a hostile pool until you
  leave, but cannot touch your ADA or rewards already earned
  ([threats](spec/vigil.md#if-a-key-is-stolen)).
- On mainnet, Settings would need a multisig or script admin and a delay of at
  least one epoch (`432,000,000` ms). `settings-init` refuses a shorter delay;
  it does not check the admin.
- Signing with third-party wallet extensions (Lace, Eternl, Typhon) is
  untested.
- No reward withdrawal has been made on preprod yet, where rewards take three
  to four five-day epochs to arrive; the devnet tests withdraw real rewards.

## Preprod deployment

The validators are deployed on the Cardano preprod testnet, and an operator
service checks the accounts every 15 minutes. The 1-hour delay below is a
parameter of the Settings script, fixed at launch and recorded in
`frontend/src/deployment.json`; it is not stored in the Settings datum.

| | |
|---|---|
| Settings policy ID | `827c819522336bb92eb1850aedcb9f885618b687405ac9cd6fc36b5d` |
| Settings token name | `73657474696e6773` (`settings`) |
| Settings script address | `addr_test1wzp8eqv4ygekhwfwkxzs4mwtn7y9vx9ksaq94jwddlpkkhgaa90ap` |
| Delay before a Settings change applies | 1 hour |
| Settings launch | [`64176f27…5643`](https://preprod.cardanoscan.io/transaction/64176f272a25c31f95d0df63eeab3468fe51a1aad3e135e312f68c8df8be5643) |
| Operator key hash | `3934da6ce47079b8d8cf180531dbc54014b833c85537f00aa65d6c76` |
| Fee treasury | `addr_test1qp9lthpv0yccg0sq8gnrgvpzvwdxwmpk89u08tptqkpa6x03tn3hwqp67ehht9t58sv8zul0k789j95nhyvqedm0tv6qluxvd4` |

Each account is the `account` validator applied to its own parameters (owner,
Settings, group, fee, treasury), so each has its own script hash. The live
preprod account:

| | |
|---|---|
| Account script hash (its stake credential) | `b4550ebfced9cb8e1f76530dad6e62326ed0839208735f73285cc785` |
| Account address | `addr_test1yzydt3akmzjt5skyax2t9yjscv4ug83z9jlzwgzudq7wkwd5258tlnkeew8p7ajnpkkkuc3jdmgg8ysgwd0hx2zuc7zs774uct` |
| Reward address | `stake_test17z692r4lemvuhrslwefsmttwvgexa5yrjgy8xhmn9pwv0pgfp8t4y` |
| Opened, delegated to ADACT | [`08fa05d8…3a23`](https://preprod.cardanoscan.io/transaction/08fa05d832c561ecd571cddeef02e60928afe5c6261047ac28b9f7ee18c43a23) |
| Deposit of 1,000 tADA | [`a083f64b…1bd8`](https://preprod.cardanoscan.io/transaction/a083f64ba844455320aa5595435ae8115930d934cc5dbd5f4b80bd899bad1bd8) |
| Operator moved it to GRADA | [`091b25c5…c55e`](https://preprod.cardanoscan.io/transaction/091b25c5236afe883113bfd47a15b62342879af9f497cda2154fc8e7f936c55e) |

Group `core` holds twelve preprod pools. Ten pass Vigil's checks; two are
listed to show what Vigil reacts to: ADACT has made no blocks since epoch 324,
and RUST1 is above the 90% saturation limit. The account was opened on ADACT on
purpose, before Automatic opening existed.
The operator's next pass moved it to GRADA, the best eligible pool, and wrote
the reason on chain under metadata label `84445`: code `no_blocks`, with no
blocks in either of the last two epochs. The pass after that left it in place.

![The Vigil web app on preprod: 1,000 test ADA on GRADA after the operator's move from ADACT](docs/img/overview-preprod.png)

*The live preprod account in the web app, after the operator moved it off ADACT
to GRADA.*

An earlier preprod account, opened before the validator checked the Settings
address itself, went through the rest of the lifecycle: the operator moved it
([`61e28161…2473`](https://preprod.cardanoscan.io/transaction/61e28161b6641c1d5ffccf8f148c62ae58361e588649bd9755a837ce79d72473)),
its owner closed it
([`999d1b29…93af`](https://preprod.cardanoscan.io/transaction/999d1b29086066acee842f1404359a326bdc70e048a074684e0e020a35fe93af))
and reclaimed the ADA
([`4d0ea007…0690`](https://preprod.cardanoscan.io/transaction/4d0ea0078ae38efb28fc31a674c42de8dc66929d868003be8dc216dd056d0690)).

## For developers

Each account is a staking script, `account`, used as the stake part of the
owner's address; spending from that address checks only the owner's key. The
operator, the pause flag and the pool groups live in one shared
ContractsLibrary Settings UTxO.

`just build` builds everything and `just test` tests everything: the
validators, the off-chain library, the web app, and the devnet lifecycle tests,
which use real staking rewards and the 5% fee. The devnet tests need Yaci
DevKit and are skipped without it; `CARDANO_INIT_REQUIRE_DEVNET=1 just test`
makes them mandatory. The browser end-to-end tests run with `just test-e2e`,
after a one-time Chromium install described in the development guide.
Every pull request runs all of these.

More: the [spec](spec/vigil.md), [architecture](docs/architecture.md),
[development guide](docs/development.md) (commands, CLI, troubleshooting),
[decision records](docs/adr/) and [friction log](docs/FRICTION.md).

## Roadmap

- Pool lists that users define on chain.
- Control of Settings moving from a team key to a multisig and then a DAO.
- An opt-in vault mode: the payment part of the address is a script too, so
  staked ADA can also be supplied to lending or liquidity, on top of staking
  rewards.

## Team

Clark Alesna (solo).

## License

The source is public so it can be read and reviewed. It is not open source:
all rights are reserved, and no licence to use, copy, modify or deploy it is
granted, except that you may build and run it locally to review or evaluate it.
See [LICENSE](LICENSE). Third-party components keep their own licences.

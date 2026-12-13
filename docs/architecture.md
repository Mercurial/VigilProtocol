# Vigil architecture

This page shows how Vigil fits together: its parts, an account's life, the main
transactions and the account address. The exact validator rules are in the
[spec](../spec/vigil.pdf), section 12.4, Validator rules. The reasons behind
each design choice are in the [decision records](adr/).

## Components

An owner works through the web app (with a CIP-30 wallet) or the CLI. Both use
the same off-chain library. The operator service finds accounts from their
`open` announcements under metadata label `84445`, fetches live pool metrics,
and submits re-delegations with the reason attached as metadata.

Moving ADA in and out of an account only needs the owner's payment key. Only
the operator's re-delegation reads the shared Settings UTxO.

```mermaid
flowchart LR
    OwnerWallet["Owner wallet (CIP-30 or CLI)"]
    WebApp["Web app"]
    Operator["Operator key"]
    OffChain["Off-chain library and CLI"]
    OperatorSvc["Operator service"]
    PoolData["Pool data (Demeter / Blockfrost / Koios)"]
    Metadata["Tx metadata (label 84445)"]

    subgraph BaseAddr["Account base address"]
        PayPart["Payment: owner key"]
        StakePart["Stake: account script"]
    end

    AccountScript["account validator"]
    Settings["Settings UTxO"]
    Pools["Stake pools in the group"]
    Treasury["Treasury address"]

    OwnerWallet -->|"signs"| WebApp
    WebApp -->|"builds tx, reads status"| OffChain
    WebApp -->|"pool metrics"| PoolData
    WebApp -->|"rebalance activity"| Metadata
    OwnerWallet -->|"signs CLI actions"| OffChain
    Operator -->|"signs rebalance"| OperatorSvc
    OperatorSvc -->|"finds accounts, writes reason"| Metadata
    OperatorSvc -->|"pool metrics"| PoolData
    OperatorSvc -->|"reads each pass"| Settings
    OperatorSvc -->|"builds rebalance tx"| OffChain
    OffChain -->|"writes open announcement"| Metadata
    OffChain -->|"deposits and spends ADA"| PayPart
    OffChain -->|"certificates and withdrawals"| AccountScript
    OffChain -->|"admin updates"| Settings
    StakePart -.->|"invokes"| AccountScript
    AccountScript -->|"reads (operator only)"| Settings
    AccountScript -->|"delegates stake"| Pools
    AccountScript -->|"requires fee output"| Treasury
```

## Account lifecycle

`open` makes an account active and delegated. From then on the owner stays in
control whether Settings is live or paused. Pausing and unpausing are Settings
updates that take effect after `applyDelay`; only closing Settings is
immediate.

Leaving takes two steps. `close` deregisters the stake credential and refunds
the 2 ADA deposit. `reclaim` then moves the remaining ADA back to the owner's
wallet.

```mermaid
stateDiagram-v2
    state "Not opened" as NotOpened
    state "Open and delegated" as Open
    state "Paused (operator blocked, owner free)" as Paused
    state "Closed" as Closed
    state "Funds reclaimed" as Reclaimed

    [*] --> NotOpened
    NotOpened --> Open : open (register, delegate, abstain)
    Open --> Open : deposit, rebalance, withdraw, partial reclaim
    Open --> Paused : admin pauses (after applyDelay)
    Paused --> Open : admin unpauses (after applyDelay)
    Paused --> Paused : owner deposit, withdraw, partial reclaim
    Open --> Closed : owner close (refunds 2 ADA)
    Paused --> Closed : owner close (never blocked by pause)
    Closed --> Reclaimed : owner reclaim (ADA back to wallet)
    Reclaimed --> [*]
```

## Transactions

### Opening an account and depositing

One owner-signed `open` transaction registers the stake credential, delegates
to the chosen pool, sets the vote delegation to always-abstain and attaches the
`open` announcement under label `84445`. The owner branch never reads Settings.
A `deposit` is a plain payment to the account's base address and does not run
the script. The web app picks the group and starting pool for new accounts
([ADR 0018](adr/0018-automatic-opening-on-core.md)); the CLI takes both as
arguments.

```mermaid
sequenceDiagram
    actor Owner
    participant OffChain as Off-chain CLI/lib
    participant Ledger as Cardano ledger
    participant Account as account validator

    Owner->>OffChain: open(group, pool)
    OffChain->>OffChain: deriveAccount(owner, settings NFT, group, fee_bps, treasury)
    OffChain->>Owner: sign open tx (certs + open metadata)
    Owner->>Ledger: submit open tx
    Ledger->>Account: publish(certificate) for each cert
    Account-->>Ledger: owner signed (Settings not read)
    Ledger-->>Owner: stake credential active (2 ADA deposit locked)

    Owner->>OffChain: deposit(lovelace)
    Owner->>Ledger: submit transfer to account.baseAddress
    Ledger-->>Owner: UTxO at owner payment key (script does not run)
```

### Operator re-delegation

Each operator pass finds active accounts, reads Settings once, fetches each
group's pool metrics once and decides whether an account should move. A
`rebalance` transaction is signed and paid for by the operator alone, one per
moved account. It fetches the live Settings UTxO again as a reference input
and carries the reason under label `84445`. A manual CLI `rebalance` carries no
reason.

The validator checks the certificate shape, reads Settings through the fixed
Settings NFT, and accepts only if Settings is not paused, the operator signed,
and the target pool is in the account's group.

```mermaid
sequenceDiagram
    participant OpSvc as Operator service
    participant Indexer as Indexer / pool data
    participant Settings as Settings UTxO
    participant Ledger as Cardano ledger
    participant Account as account validator

    OpSvc->>Indexer: discoverAccounts (label 84445), keep active ones
    OpSvc->>Settings: read once per pass
    Settings-->>OpSvc: Config(operator, paused, groups)
    OpSvc->>Indexer: fetchPools once per group
    OpSvc->>OpSvc: decideRebalance(metrics, currentPool, thresholds)
    OpSvc->>Ledger: submit rebalance tx (delegation + fresh Settings ref + reason)
    Ledger->>Account: publish(DelegateCredential)
    Account->>Account: owner did not sign
    Account->>Account: certificate is a pool delegation
    Account->>Settings: settings.read(tx, settings_policy, settings_token_name)
    Settings-->>Account: Config(operator, paused, groups)
    Account->>Account: not paused, operator signed, pool in groups[group]
    Account-->>Ledger: True (delegation updated, no fee)
```

### Withdrawing rewards with the fee

`withdraw` needs only the owner's signature and never reads Settings. The
script computes the fee, rounded up and capped. When the fee is positive it
requires an output to the treasury of at least the fee, tagged with the reward
account as an inline datum. A zero withdrawal, or a fee rate of 0, needs no fee
output.

```mermaid
sequenceDiagram
    actor Owner
    participant OffChain as Off-chain CLI/lib
    participant Ledger as Cardano ledger
    participant Account as account validator
    participant Treasury as Treasury address

    Owner->>OffChain: withdraw
    OffChain->>Ledger: query withdrawable rewards
    Ledger-->>OffChain: amount
    OffChain->>OffChain: calculateFee(amount, fee_bps) and min ADA
    OffChain->>Owner: sign tx (withdrawal + tagged fee output if fee > 0)
    Owner->>Ledger: submit withdraw tx
    Ledger->>Account: withdraw(reward_account)
    Account->>Account: owner signed (Settings not read)
    Account->>Account: fee = calculate_fee(amount, fee_bps)
    Account->>Account: if fee > 0, treasury output >= fee with InlineDatum(reward_account)
    Account-->>Ledger: True
    Ledger->>Treasury: tagged fee output (when fee > 0)
    Ledger-->>Owner: net rewards to owner wallet
```

### A web app transaction

Every web app action (`open`, `deposit`, `withdraw`, `reclaim`, `close`) is
built once for review, and the wallet signs exactly that transaction; nothing
is rebuilt silently ([ADR 0013](adr/0013-sign-reviewed-transaction-only.md)).
The app takes the hash from the signed bytes and submits through the wallet,
falling back to the chain provider with the same signed bytes. Each attempt
ends as Submitted, Rejected or Unknown
([ADR 0014](adr/0014-post-sign-three-outcomes.md)).

```mermaid
sequenceDiagram
    actor User
    participant Dialog as Web app dialog
    participant Live as Live API
    participant Wallet as CIP-30 wallet
    participant Provider as Chain provider
    participant Chain as Cardano ledger

    User->>Dialog: choose action and amount
    Dialog->>Live: buildTx(kind, opts)
    Live->>Provider: read Settings, UTxOs, protocol params
    Provider-->>Live: chain state
    Live-->>Dialog: exact fees
    User->>Dialog: click Confirm
    Dialog->>Live: action(opts) on the prepared tx
    Live->>Wallet: signTx(preparedTx)
    Wallet-->>Live: witness set (hash taken from signed tx)
    Live->>Wallet: submitTx(signedTx)
    opt Wallet submit fails without a ledger rejection
        Live->>Provider: submitTx(same signedTx, no second signature)
    end
    alt Submitted
        Live-->>Dialog: pending (txHash)
        Dialog->>Live: awaitConfirmation(txHash), up to 180 s
        Live->>Provider: poll UTxOs
        Chain-->>Provider: tx in a block
        Provider-->>Live: confirmed UTxOs
        Dialog->>Live: refresh session and account
        Live-->>Dialog: Confirmed
    else Rejected (recognised ledger failure)
        Live-->>Dialog: rejected
    else Unknown (network error, timeout, 429/5xx, hash mismatch)
        Live->>Provider: one lookup by txHash
        Live-->>Dialog: unknown (kept as pending, Confirm disabled)
    end
```

## The account address

An account's base address pairs the owner's payment key with the `account`
script as its stake credential. The ledger checks spends from that address
against the owner's key alone; certificates and reward withdrawals run the
`account` validator.

```mermaid
flowchart LR
    subgraph Addr["account.baseAddress"]
        direction TB
        Payment["Payment part: owner key"]
        Stake["Stake part: account script"]
    end

    Spend["Receiving and spending ADA (deposit, reclaim)"]
    Staking["Certificates and reward withdrawals"]

    Payment -->|"checked by ledger, script never runs"| Spend
    Stake -->|"invokes account validator"| Staking
```

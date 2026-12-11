# Vigil Architecture

This document shows Vigil's components, account lifecycle, transaction flows,
and base-address layout. Exact validator rules are in
[spec/vigil.md](../spec/vigil.md), and the rationale for each design choice is
in [docs/adr/](adr/).

## Components

The owner's wallet builds transactions through the web app (`frontend/`,
connected via CIP-30) or the CLI (`off-chain/src/cli.ts`), both backed by the
off-chain library (`vigil-off-chain`). The operator service
(`off-chain/src/operator.ts`) discovers accounts from metadata label `84445`,
fetches live pool metrics, and submits re-delegations with reason metadata.
Normal ADA spends touch only the payment key of the account base address; only
operator re-delegation reads the shared ContractsLibrary Settings UTxO
(`settings_typed`).

```mermaid
flowchart LR
    OwnerWallet["Owner wallet (CIP-30 or CLI)"]
    WebApp["Web app (frontend/)"]
    Operator["Operator (config.operator)"]
    OffChain["Off-chain library and CLI (vigil-off-chain)"]
    OperatorSvc["Operator service (operator.ts)"]
    PoolData["Pool data (Demeter / Blockfrost / Koios)"]
    Metadata["Tx metadata (label 84445)"]

    subgraph BaseAddr["Account base address"]
        PayPart["Payment: owner key"]
        StakePart["Stake: Script(account_hash)"]
    end

    AccountScript["account validator"]
    Settings["Settings UTxO (settings_typed)"]
    Pools["Stake pools (groups[group])"]
    Treasury["Treasury address"]

    OwnerWallet -->|"connects via CIP-30, signs tx"| WebApp
    WebApp -->|"builds tx, reads Settings and status"| OffChain
    WebApp -->|"fetches group pool metrics"| PoolData
    WebApp -->|"reads rebalance activity"| Metadata
    OwnerWallet -->|"signs CLI open, deposit, withdraw, close, reclaim"| OffChain
    Operator -->|"signs rebalance"| OperatorSvc
    OperatorSvc -->|"discovers open, writes rebalance reason"| Metadata
    OperatorSvc -->|"fetches group pool metrics"| PoolData
    OperatorSvc -->|"reads Settings once"| Settings
    OperatorSvc -->|"builds rebalance tx"| OffChain
    OffChain -->|"writes open announcement"| Metadata
    OffChain -->|"deposits and spends ADA"| PayPart
    OffChain -->|"submits certs and withdrawals"| AccountScript
    OffChain -->|"reads and updates (admin)"| Settings
    StakePart -.->|"invokes publish and withdraw"| AccountScript
    AccountScript -->|"reads ref input (operator branch only)"| Settings
    AccountScript -->|"delegates stake"| Pools
    AccountScript -->|"enforces tagged fee output"| Treasury
```

## Account lifecycle

An account starts inactive, becomes active and delegated on `open`, and stays
under owner control regardless of whether Settings is live or paused. Pausing
and unpausing are Settings updates and take effect after `applyDelay` (only
closing Settings is immediate). Leaving completely takes two steps: `close`
deregisters the stake credential (refunding the 2 ADA deposit), and `reclaim`
moves the remaining base-address ADA back to the owner's wallet.

```mermaid
stateDiagram-v2
    state "Not opened" as NotOpened
    state "Open and delegated" as Open
    state "Paused (operator blocked, owner free)" as Paused
    state "Closed" as Closed
    state "Funds reclaimed" as Reclaimed

    [*] --> NotOpened
    NotOpened --> Open : open (register, delegate pool and vote)
    Open --> Open : deposit, rebalance, withdraw, partial reclaim
    Open --> Paused : admin settings-set --paused true (after applyDelay)
    Paused --> Open : admin settings-set --paused false (after applyDelay)
    Paused --> Paused : owner deposit, withdraw, partial reclaim
    Open --> Closed : owner close (withdraw remaining, refund 2 ADA)
    Paused --> Closed : owner close (never blocked by pause)
    Closed --> Reclaimed : owner reclaim (complete exit, move ADA to wallet)
    Reclaimed --> [*]
```

## Transaction sequences

### Opening an account and depositing

`open` registers the account's stake credential, delegates stake to the chosen
pool, sets vote delegation to always-abstain, and attaches an `open`
announcement under metadata label `84445` in one owner-signed transaction; the
owner branch succeeds without reading Settings. `deposit` then sends ADA to
`account.baseAddress`, which never invokes the script.

```mermaid
sequenceDiagram
    actor Owner
    participant OffChain as Off-chain CLI/lib
    participant Ledger as Cardano ledger
    participant Account as account validator

    Owner->>OffChain: open(group, pool)
    OffChain->>OffChain: deriveAccount(owner, settings NFT, group, fee_bps, treasury)
    OffChain->>Owner: sign open tx (certs + label 84445 open metadata)
    Owner->>Ledger: submit open tx
    Ledger->>Account: publish(certificate) for each cert
    Account-->>Ledger: is_authorized(owner) is True (Settings not read)
    Ledger-->>Owner: stake credential active (2 ADA deposit locked)

    Owner->>OffChain: deposit(lovelace)
    Owner->>Ledger: submit transfer to account.baseAddress
    Ledger-->>Owner: UTxO locked at owner payment key (script does not run)
```

### Operator re-delegation

An operator pass discovers active accounts from metadata label `84445`, reads
Settings once, fetches each group's pool metrics once, and runs
`decideRebalance`. When an account should move, `rebalance` attaches the live
Settings UTxO as a reference input and label `84445` reason metadata, signed
only by the operator. The `account` validator verifies the certificate shape,
reads `VigilSettings` via the fixed Settings NFT parameters, checks `!paused`
and `is_authorized(config.operator)`, and confirms the target pool is in
`groups[group]`.

```mermaid
sequenceDiagram
    participant OpSvc as Operator service
    participant Indexer as Indexer / PoolSource
    participant Settings as Settings UTxO
    participant Ledger as Cardano ledger
    participant Account as account validator

    OpSvc->>Indexer: discoverAccounts (label 84445) + verify active
    OpSvc->>Settings: read Settings UTxO once
    Settings-->>OpSvc: Config(operator, paused, groups)
    OpSvc->>Indexer: fetchPools(groups[group]) once per group
    OpSvc->>OpSvc: decideRebalance(metrics, currentPool, thresholds)
    OpSvc->>Ledger: submit rebalance tx (DelegateBlockProduction + Settings ref + label 84445 reason)
    Ledger->>Account: publish(DelegateCredential)
    Account->>Account: is_authorized(owner) is False
    Account->>Account: match DelegateCredential + DelegateBlockProduction
    Account->>Settings: settings.read(tx, settings_policy, settings_token_name)
    Settings-->>Account: Config(operator, paused, groups)
    Account->>Account: check !paused, is_authorized(operator), stake_pool in groups[group]
    Account-->>Ledger: True (delegation updated, no fee)
```

### Reward withdrawal with fee output

`withdraw` runs under owner authorisation and never reads Settings. The script
computes the clamped, rounded-up fee; whenever the fee is positive, it requires
an output to `treasury` carrying at least `fee` lovelace and
`InlineDatum(reward_account)`. A zero withdrawal, or a rate of 0, requires no
fee output.

```mermaid
sequenceDiagram
    actor Owner
    participant OffChain as Off-chain CLI/lib
    participant Ledger as Cardano ledger
    participant Account as account validator
    participant Treasury as Treasury address

    Owner->>OffChain: withdraw
    OffChain->>Ledger: query withdrawableRewards
    Ledger-->>OffChain: amount
    OffChain->>OffChain: compute calculateFee(amount, fee_bps) and minCoin
    OffChain->>Owner: sign tx (withdrawal + tagged treasuryFee output if fee > 0)
    Owner->>Ledger: submit withdraw tx
    Ledger->>Account: withdraw(reward_account)
    Account->>Account: check is_authorized(owner) (Settings not read)
    Account->>Account: fee = calculate_fee(amount, fee_bps)
    Account->>Account: if fee > 0, check treasury output >= fee with InlineDatum(reward_account)
    Account-->>Ledger: True
    Ledger->>Treasury: tagged fee output (when fee > 0)
    Ledger-->>Owner: net rewards to owner wallet
```

### A web app transaction: review, sign, submit, confirm

Every web app action (`open`, `deposit`, `withdraw`, `reclaim`, `close`) builds
once in `buildTx` and signs only that prepared transaction (`requirePrepared`),
with no silent rebuild. After signing, the live API derives the transaction hash
from the signed CBOR, submits through the wallet first and falls back to the
chain provider with the same signed bytes if needed, and classifies the result
into Submitted, Rejected, or Unknown (see [ADR 0013](adr/0013-sign-reviewed-transaction-only.md)
and [ADR 0014](adr/0014-post-sign-three-outcomes.md)).

```mermaid
sequenceDiagram
    actor User
    participant Dialog as Web app (TxDialog, AppShell)
    participant Live as Live API
    participant Wallet as CIP-30 wallet
    participant Provider as Chain provider
    participant Chain as Cardano ledger

    User->>Dialog: choose action and amount
    Dialog->>Live: buildTx(kind, opts)
    Live->>Provider: read Settings, UTxOs, protocol params
    Provider-->>Live: chain state
    Live-->>Dialog: exact fees (caches preparedTx and cache gen)
    User->>Dialog: click Confirm
    Dialog->>Live: action(opts) via requirePrepared()
    Live->>Wallet: signTx(preparedTx)
    Wallet-->>Live: witness set (txHash derived from signed CBOR)
    Live->>Wallet: submitTx(signedTx)
    opt Wallet submit fails without a ledger rejection (or absent)
        Live->>Provider: submitTx(same signedTx, no second sign)
    end
    alt Submitted (matching 64-hex hash, or found by lookup)
        Live-->>Dialog: pending (txHash)
        Dialog->>Live: awaitConfirmation(txHash), waits up to 180 s
        Live->>Provider: poll fetchUTxOs and wallet address UTxOs
        Chain-->>Provider: tx included in block
        Provider-->>Live: confirmed UTxOs
        Dialog->>Live: refresh session and account (15 s cap)
        Live-->>Dialog: Confirmed
    else Rejected (recognised ledger failure, inputs-spent checked first)
        Live-->>Dialog: rejected (nothing sent, or inputs spent)
    else Unknown (network, timeout, 429/5xx, mismatch, uncertain retry)
        Live->>Provider: single lookup fetchUTxOs(txHash)
        Live-->>Dialog: unknown (tracked as pending, Confirm disabled up to 180 s)
    end
```

## Account base address anatomy

A Vigil account's base address pairs the owner's payment key with the `account`
script hash as its stake credential. Spending ADA from that address is checked
by the ledger against the owner's payment key alone, while certificates and
reward withdrawals invoke the `account` validator.

```mermaid
flowchart LR
    subgraph Addr["account.baseAddress (Cardano base address)"]
        direction TB
        Payment["Payment part: VerificationKey(owner)"]
        Stake["Stake part: Script(account_hash)"]
    end

    Spend["Receiving and spending ADA (deposit, reclaim)"]
    Staking["Certificates and reward withdrawals"]

    Payment -->|"checked by ledger, script never runs"| Spend
    Stake -->|"invokes account validator"| Staking
```

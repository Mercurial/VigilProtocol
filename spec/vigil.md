# Vigil protocol

This document says what Vigil enforces on chain, what its operator does by
policy, how an owner leaves, what data the protocol relies on, and what happens
when something fails. The on-chain rules hold whatever any software does. The
operator policy is off-chain code that a different operator could change
without touching the validator.

In short: each user has an account, a staking script applied to that user's
parameters. The user's ADA stays at an address whose payment part is the
user's own credential. The owner can publish any certificate and withdraw
rewards without anyone else's approval. An operator can only re-delegate the stake to a pool in
the account's curated group. The owner pays a fee to the Vigil treasury only
when withdrawing rewards (product rate 5%, `500` bps); changing delegation
carries no protocol fee.

## Actors

| Actor | Role |
|-------|------|
| Owner | Controls `owner` (key or script). Holds the ADA, publishes any certificate and withdraws rewards. |
| Operator | Controls `config.operator` in Settings. Re-delegates accounts within their pool group while Settings is live. |
| Admin | Owns the contracts-library `settings_typed` UTxO. Changes the operator, the pause flag and the pool groups after `apply_delay`. |
| Treasury | Receives withdrawal fees at the fixed `treasury` address. |

## On-chain rules

### Account address

A user holds ADA at the base address `(owner_payment, Inline(Script(account_hash)))`,
where `account_hash` is the hash of `account` applied to its parameters.
Spending those UTxOs checks only `owner_payment` and never runs `account`.

### Validator parameters

The `account` validator takes, in order:

- `owner: Credential`: key or script, checked with `contracts_library/authorization.is_authorized`.
- `settings_policy: PolicyId`, `settings_token_name: AssetName`: the NFT that identifies the Settings UTxO.
- `group: ByteArray`: the account's curated pool group. The identifier is
  fixed for the account; the pools listed under it in Settings change when the
  admin changes Settings.
- `fee_bps: Int`: withdrawal fee in basis points (product default `500`, clamped to `[0, 1_000]`).
- `treasury: Address`: the exact address that receives withdrawal fees.

### Settings value

The value lives in `SettingsDatum.current` of a contracts-library
`settings_typed` UTxO found by `(settings_policy, settings_token_name)`. It is
wrapped in one field to match the `Constr(0, [_])` shape `settings_typed`
requires: `VigilSettings { config: Config { operator, paused, groups } }`
(`Constr 0 [Constr 0 [operator, paused, groups]]`), where `operator: Credential`,
`paused: Bool` and `groups: Pairs<ByteArray, List<StakePoolId>>`.

`settings.read` requires the reference input to hold exactly the NFT
`(settings_policy, settings_token_name)` (`has_nft_strict`) and to sit at the
Settings script itself (`payment_credential == Script(settings_policy)`). The
address check means `account` does not rely on ContractsLibrary alone to keep
the NFT at the script. Vigil still relies on ContractsLibrary's one-shot mint
and its `Close` burn, so no second NFT can exist or outlive closure.

Every change to the Settings datum, including `paused = True` and a new
`operator`, goes through `Propose` and `Apply` and waits for `apply_delay` plus
the proposal validity window. Only closing Settings (`Close`, which burns the
NFT) is immediate. It is permanent and ends operator automation for every
existing account, without touching owners' ADA or blocking exit.

On chain, `pairs.get_first` takes the first matching key in `groups`; the
off-chain decoder rejects duplicate group keys.

### Validator rules

- `publish(_, certificate, tx)`
  1. If `is_authorized(owner, tx.extra_signatories, tx.withdrawals)`, succeed
     without reading Settings.
  2. Otherwise `certificate` must be
     `DelegateCredential { delegate: DelegateBlockProduction { stake_pool }, .. }`.
     Read Settings through `(settings_policy, settings_token_name)` and require
     `!paused`, `is_authorized(operator, tx.extra_signatories, tx.withdrawals)`
     and `stake_pool` in `groups[group]`.
- `withdraw(_, reward_account, tx)`, which never reads Settings:
  1. Require `is_authorized(owner, tx.extra_signatories, tx.withdrawals)`.
  2. Read `amount` for `reward_account` in `tx.withdrawals` and compute `fee`.
  3. If `fee > 0`, some output in `tx.outputs` must have
     `output.address == treasury`, `lovelace_of(output.value) >= fee` and
     `output.datum == InlineDatum(reward_account)`. If `fee == 0`, no fee
     output is needed.
- `spend` requires `is_authorized(owner, ...)`. Accounts never hold UTxOs at the
  script; this only lets the owner recover ADA sent by mistake to an address
  that uses the script as its payment part.
- Any other purpose (`else`) fails.

### Fee formula

`rate = clamp(fee_bps, 0, MAX_FEE_BPS)` with `MAX_FEE_BPS = 1_000` (10%).
For `amount <= 0`, `fee = 0`; otherwise
`fee = ceil(amount * rate / 10_000) = (amount * rate + 9_999) / 10_000`.

For example, withdrawing `64_011_280` lovelace at `500` bps owes
`(64_011_280 * 500 + 9_999) / 10_000 = 3_200_564` lovelace.

There is no dust waiver: withdrawing 1 lovelace at `500` bps owes 1 lovelace.
A zero withdrawal owes `0` and needs no fee output.

The fee applies to every lovelace withdrawn from `reward_account`, not only
staking rewards: a governance deposit refund credited to that reward address
pays it too.

### Invariants

Whatever the operator, the admin or any off-chain code does:

1. Only `owner` can spend ADA at the account address.
2. Only `owner` can withdraw rewards. When the fee is positive, the
   transaction must include an output to `treasury` of at least the fee,
   tagged with that reward account. The fee is computed at a rate capped at 10%
   (rounded up). The validator sets a minimum, not a maximum, and the output
   must also meet the ledger minimum (about 1.15 ADA), so a small withdrawal can
   pay more than 10% of its amount. A zero fee needs no output.
3. The operator can publish only a block-production delegation, only to a pool
   in `groups[group]`, only while `paused` is false, and only with the genuine
   Settings UTxO as a reference input.
4. No owner action reads Settings, so no state of Settings, including paused or
   closed, can block the owner.
5. `fee_bps`, `treasury` and `group` are fixed for the life of the account.

## Opening an account

The owner's `open` transaction registers the account's stake credential,
delegates it to the starting pool, sets its vote delegation to always-abstain
and attaches the `open` announcement. It takes the owner path, so the validator
does not check the starting pool against the group.

The web app opens new accounts automatically in group `core`. Without `core`,
it uses the only group, shown by its name rather than as Automatic, or, with
several groups, requires the owner to choose one. The account starts on the
pool with the best estimated return among those that pass the operator's
eligibility checks below. It gives no preference
to the wallet's current pool. When Settings has more than one group, the owner
may choose another named group before signing; it need not be a subset of
`core`. If no pool in the group is eligible, the app does not open the account.
On the local devnet the app checks the reviewed pool's eligibility again
immediately before signing. This choice is the app's, not the validator's: the CLI takes
both explicitly, `open <group> <pool>`, and the operator applies its own policy
from its next pass.

Preprod Settings has only `core` (checked 11 December 2026), so the app there
shows no picker; the local devnet has three groups. When Settings has more than
one group, you can open **Choose a pool group** before signing and pick another
named group; **Back to Automatic** returns to the default.

`group` is a validator parameter, so it is part of the account's script hash
and address. Moving to a different group means a new account: `close`,
`reclaim`, then `open` and deposit again, each a transaction the owner signs.
The Account page lists these steps under **Change pool group**. Existing
accounts keep their group.

## Operator policy

The operator service runs passes: every 15 minutes on preprod, and every 15
seconds on the local devnet. None of this policy is enforced on chain. The
reasons for each default, and the gaps still open, are in
[ADR 0012](../docs/adr/0012-rebalance-policy.md).

Each pass reads Settings once to decide, and stops if it is paused or the
operator wallet is not `config.operator`. Each move it submits fetches the
Settings UTxO again as its reference input, and the operator's wallet pays that
transaction's network fee, one transaction per moved account. It serves only accounts whose `treasury` matches its
own, whose `fee_bps` is at least `500` and whose controlled stake is at least
100 ADA; others are skipped with no transaction.

For each served account, a pool in its group is eligible unless it is (checked
in this order) `retired`, `retiring`, reporting `invalid_metrics`, `saturated`
(at or above 90%), `pledge_not_met`, or `no_blocks` (fewer than 1 block in
either of the 2 latest completed epochs the indexer reports). Eligible pools
are ranked by mean annualised delegator return over the 5 latest reported
completed epochs. The indexer's latest epochs are not guaranteed to be up to
date (see [Pool data and its limits](#pool-data-and-its-limits)).

- If the account is undelegated, delegated outside its group, or its pool is
  ineligible, it moves at once to the best eligible pool.
- If its pool is eligible, it moves only when the best pool's return is more
  than 5% higher (any higher return, if the current pool's is zero or below;
  `better_return`) and the account has not moved in the last 3 epochs. The devnet service shortens this cool-down to 1 epoch.
- If no pool in the group is eligible, it stays.

Every move the operator service makes carries a `rebalance` record (below)
with the reason; a manual CLI `rebalance` does not. Example: an
account on a pool that made no blocks in the latest completed epoch gets
`no_blocks` with `epochs_without_blocks = 1` and `live_epochs = 2`, and moves
on the next pass whatever its cool-down.

## Owner exit

On chain, the owner leaves in two steps, in any Settings state and without the
operator or admin:

1. `close` withdraws any remaining rewards, paying the fee, and deregisters the
   account's stake credential, which refunds its deposit.
2. `reclaim` spends the ADA at the account address back to the owner's wallet.
   A partial `reclaim` needs some ADA in the wallet for the network fee.

Finding the account is a separate matter. The web app rebuilds an owner's
account from the live Settings UTxO and its current group identifiers, so if
Settings is closed or the account's group is removed, the app may not find it.
Recovery then needs a client that knows the account's original parameters
(owner, Settings policy and token name, group, `fee_bps`, `treasury`) and can
sign for the owner. The CLI reads them from `off-chain/account.json`, which it
writes only for accounts it opened itself.

In Conway a stake credential can only deregister with a zero reward balance, so
closing an account that holds dust rewards means withdrawing them first and
paying a fee output of at least the ledger minimum (about 1.15 ADA). That costs
more than the dust but does not block leaving. For the same reason a small
withdrawal costs about 1.15 ADA in practice. Unwithdrawn rewards stay in the
reward account, which counts toward the delegated stake.

There is no per-account opt-out short of closing. If the owner delegates
outside the group, the operator's next pass treats it as `outside_group` and
moves the account back.

## Transaction metadata (label `84445`)

Off-chain transactions attach metadata under label `84445` so accounts can be
found from the chain and operator moves leave a public record. Every text and
byte string stays within Cardano's 64-byte metadata limit. CBOR metadata has no
float type, so fractions are integer basis points (`*_bps`, scaled by `10_000`).

### `open` announcement

Attached to the owner's `open` transaction:

- `v`: `1` (schema version)
- `type`: `"open"`
- `owner_kind`: `"key"` or `"script"`
- `owner_hash`: 28-byte owner credential hash (bytes)
- `group`: UTF-8 pool group name (1–64 bytes)
- `treasury`: 29-byte enterprise or 57-byte base CIP-19 Shelley address (bytes)
- `fee_bps`: non-negative integer fee rate in basis points

With the active Settings NFT deployment, these fields are enough to derive the
account script and reward address.

### `rebalance` activity record

Attached to an operator's re-delegation:

- `v`: `1`
- `type`: `"rebalance"`
- `account`: 28-byte account script hash (bytes)
- `from`: optional bech32 pool id (`pool1...`) left; omitted if the account was undelegated
- `to`: bech32 pool id (`pool1...`) delegated to
- `epoch`: optional non-negative integer epoch in which the operator submitted the move (used for the `better_return` cool-down)
- `reason`: a map with `code` and integer details, one of:
  - `not_delegated`
  - `outside_group` (`current_pool`)
  - `retired` (optional `retiring_epoch`)
  - `retiring` (`retiring_epoch`)
  - `invalid_metrics`
  - `saturated` (`saturation_bps`, `max_saturation_bps`)
  - `pledge_not_met` (`pledge` in lovelace)
  - `no_blocks` (`epochs_without_blocks`, `live_epochs`)
  - `better_return` (`current_return_bps`, `best_return_bps`)

### Trust rule

Metadata is unauthenticated: anyone can publish anything under label `84445`.
Discovery must validate each payload strictly, rebuild the account script
against the active Settings deployment, keep only accounts whose derived stake
credential is registered on chain, and deduplicate by script hash. It skips
malformed or unregistered entries silently and never halts a run over them.

## Pool data and its limits

The operator decides from pool metrics read from Koios or a
Blockfrost-compatible API; on the local devnet they come from a simulator,
combined with real block counts for the pools that run a node. These are
reports, not chain state the validator can check.

- An epoch missing from the history counts as an epoch without blocks, so a
  new pool, a short history or a lagging indexer can flag a healthy pool.
- Koios and Blockfrost compute return and saturation differently, so rankings
  can differ between providers.
- The saturation check does not account for the size of the account being
  moved; a very large account could push its target past 90%.
- The cool-down reads the last move from unauthenticated `rebalance` metadata,
  so a forged record can delay a `better_return` move. Moves for an ineligible
  pool are not affected.

## Failure cases

| Situation | What happens |
|---|---|
| The operator is offline | No moves. Owners are unaffected. |
| Settings is paused | The validator rejects operator moves. Owners are unaffected. |
| Settings is closed | Automation ends for good for every account. Owners can still leave on chain, but the web app may not find their accounts (see [Owner exit](#owner-exit)). |
| An account's group is removed from Settings | The validator rejects operator moves for it. The owner can still leave on chain, but the web app may not find the account. |
| No eligible pool in the group | The account stays where it is. |
| Pool data for a group cannot be fetched | Its accounts are reported as errors and none of them moves; the pass continues. |
| An account cannot be processed | It is reported as an error; the pass continues. |
| A withdrawal's fee output is missing, too small or untagged | The validator rejects the transaction. |

## Threats

Tests are in `on-chain/validators/account.ak`.

| Threat | What stops it | Tests |
|--------|---------------|-------|
| Stolen operator key | The operator branch reads Settings, requires `!paused` and `stake_pool` in `groups[group]`, and rejects every other certificate and all withdrawals. See [below](#if-a-key-is-stolen). | `fail_operator_delegate_pool_outside_group`, `fail_operator_delegate_pool_in_other_group`, `fail_operator_delegate_when_paused` |
| Stolen admin key | Owner paths never read Settings; `fee_bps` and `treasury` are fixed per account. See [below](#if-a-key-is-stolen). | `success_owner_unregister_without_settings`, `success_owner_publish_when_paused`, `fail_operator_pending_next_settings_not_active` |
| Operator tries vote delegation, registration, deregistration, governance or pool certificates, or a withdrawal | The operator branch accepts only `DelegateCredential` with `DelegateBlockProduction`; `withdraw` accepts only `owner`. | `fail_operator_delegate_vote`, `fail_operator_delegate_both`, `fail_operator_register`, `fail_operator_register_and_delegate`, `fail_operator_unregister`, `fail_operator_register_drep`, `fail_operator_register_pool`, `fail_operator_withdraw` |
| Fake or displaced Settings UTxO as reference input | `settings.read` requires `has_nft_strict` with the fixed `(settings_policy, settings_token_name)` and `payment_credential == Script(settings_policy)`. | `fail_operator_wrong_settings_nft`, `fail_operator_wrong_settings_token_name`, `fail_operator_settings_nft_with_extra_token`, `fail_operator_settings_at_non_script_address`, `fail_operator_missing_settings` |
| Paused or closed Settings traps the owner | The owner `publish` branch and all of `withdraw` never read Settings. | `success_owner_unregister_without_settings`, `success_owner_publish_when_paused`, `success_owner_paths_ignore_settings_at_non_script_address`, `success_withdraw_with_exact_fee` |
| One fee output satisfies several accounts in one transaction | The fee output must carry `InlineDatum(reward_account)`. | `fail_withdraw_fee_wrong_account_tag`, `fail_withdraw_fee_untagged`, `fail_two_key_owner_accounts_cannot_share_fee_output`, `success_two_accounts_cannot_share_single_fee_output` |
| A huge `fee_bps` blocks withdrawals | `calculate_fee` clamps `fee_bps` to `1_000` (10%); a zero withdrawal needs no fee output. | `success_withdraw_fee_bps_clamped`, `success_withdraw_zero_without_fee_output` |
| A script owner's single withdrawal authorises several accounts | Not stopped by `account`: `is_authorized` looks for `owner` anywhere in `tx.withdrawals` (withdraw-0). The owner script must constrain the transaction's certificates and withdrawals itself. Each withdrawing account still owes its own tagged fee output. | `success_script_owner_authorises_two_accounts_with_separate_fees`, `fail_script_owner_withdraw_without_owner_withdrawal` |

### If a key is stolen

A thief with the operator key can move accounts only between pools already in
their group, and only while Settings is not paused. That lasts until the admin
replaces the operator or pauses Settings, which both wait `apply_delay` plus
the proposal window, or closes Settings, which is immediate. The damage is
bounded by the worst listed pool in the group for the affected epochs.

A thief with the admin key can, after `apply_delay` plus the proposal window,
install a hostile operator and replace every group with a hostile pool (for
example one with a 100% margin). That redirects future staking rewards until
each owner closes their account and moves their ADA away. The thief can also
close Settings at once, which ends automation for good but loses no funds. The
thief cannot move ADA, withdraw or redirect rewards already earned, raise fees
or block exit.

Owners cannot stay registered and opt out, because the hostile operator can
move them back in the next block, and a delegation change takes about two
epochs to settle. With a single shared admin key, overwriting the thief's
proposals is an endless race. The real admin's only decisive move is to close
Settings at once, which ends automatic re-delegation for existing accounts with
no funds lost.

The delay cuts both ways. Pausing and replacing the operator wait for
`apply_delay` as well, so a longer delay protects owners against a stolen admin
key but gives a stolen operator key longer to act. What really bounds operator
damage is the quality of the curated group list, not the pause flag.

## Limits and non-goals

- No per-user pool whitelists on chain; accounts follow a curated `group`.
- No DAO governance. An admin controls Settings; every change but closing
  waits for `apply_delay`.
- On mainnet, Settings would need a multisig or script admin and a delay of at
  least one epoch (`432,000,000` ms). `settings-init` refuses a shorter delay;
  it does not check the admin.
- No pooled liquidity; ADA stays at each user's own address.
- A live operator can still pick the worst-performing pool in the `group`
  until the admin removes that pool or the owner leaves (closes the
  account and moves the ADA away).
- `contracts-library-aiken` is pre-release and unaudited, and its
  `authorization` module is experimental.

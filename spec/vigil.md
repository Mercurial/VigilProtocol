# Vigil protocol

## Overview

Vigil is a non-custodial stake delegation manager for Cardano. Each user gets an
**account** — a parameterised staking script (`account`). The user's ADA stays
at a base address whose payment part is the user's own credential and whose
staking part is this script, so ADA never leaves the user's custody. The owner
can publish any certificate and withdraw rewards at any time; a Vigil operator
can only re-delegate stake to a pool in the account's curated group.

**Who pays:** the owner pays a fee to the Vigil treasury only when withdrawing
staking rewards (product rate: 5% / `500` bps). Delegation changes carry no
protocol fee.

## Actors

| Actor | Role |
|-------|------|
| Owner | Controls `owner` (key or script); holds the ADA, publishes any certificate, and withdraws rewards. |
| Operator | Controls `config.operator` in Settings; re-delegates accounts within their assigned pool group while live. |
| Admin | Owns the contracts-library `settings_typed` UTxO; updates operator, pause flag, and pool groups after `apply_delay`. |
| Treasury | Receives reward withdrawal fees at the fixed `treasury` address. |

## Account address

A user holds ADA at a Cardano base address `(owner_payment, Inline(Script(account_hash)))`,
where `account_hash` is the hash of `account` applied to its parameters. Spending
UTxOs only checks `owner_payment` and never invokes `account`.

## Validator: `account`

Parameters (in order):

- `owner: Credential`: key or script authorised via `contracts_library/authorization.is_authorized`.
- `settings_policy: PolicyId`, `settings_token_name: AssetName`: NFT identifying the Settings UTxO.
- `group: ByteArray`: curated pool group id for this account.
- `fee_bps: Int`: reward fee in basis points (product default `500`, clamped to `[0, 1_000]`).
- `treasury: Address`: exact address receiving withdrawal fees.

### Settings value

Stored in `SettingsDatum.current` of a contracts-library `settings_typed` UTxO
referenced by `(settings_policy, settings_token_name)`. Wrapped in one field to
match `settings_typed`'s `Constr(0, [_])` predicate:
`VigilSettings { config: Config { operator, paused, groups } }`
(`Constr 0 [Constr 0 [operator, paused, groups]]`), where `operator: Credential`,
`paused: Bool`, and `groups: Pairs<ByteArray, List<StakePoolId>>`.

`settings.read` requires that the reference input holds the exact NFT
`(settings_policy, settings_token_name)` (`has_nft_strict`) **and** sits at the
Settings script itself (`payment_credential == Script(settings_policy)`). That
check keeps `account` from relying on ContractsLibrary alone to keep the NFT at
the script; Vigil still relies on ContractsLibrary's one-shot mint and `Close`
burn rules so that no second NFT can exist or survive closure.

Every Settings datum change — including setting `paused = True` and replacing
`operator` — goes through `Propose` and `Apply` and waits for `apply_delay`
plus the proposal validity window. Only closing Settings (`Close`, burning the
NFT) is immediate and permanent: it ends operator automation for all existing
accounts without touching owners' ADA or blocking exit.

On chain, `pairs.get_first` reads the first matching key in `groups`; the
off-chain decoder rejects duplicate group keys.

### Rules

- **`publish(_, certificate, tx)`**:
  1. If `is_authorized(owner, tx.extra_signatories, tx.withdrawals)`, succeed
     without reading Settings.
  2. Otherwise `certificate` must be
     `DelegateCredential { delegate: DelegateBlockProduction { stake_pool }, .. }`.
     Read Settings via `(settings_policy, settings_token_name)` and require
     `!paused`, `is_authorized(operator, tx.extra_signatories, tx.withdrawals)`,
     and `stake_pool` in `groups[group]`.
- **`withdraw(_, reward_account, tx)`** (never reads Settings):
  1. Require `is_authorized(owner, tx.extra_signatories, tx.withdrawals)`.
  2. Read `amount` for `reward_account` in `tx.withdrawals` and compute `fee`.
  3. If `fee > 0`, some output in `tx.outputs` must have
     `output.address == treasury`, `lovelace_of(output.value) >= fee`, and
     `output.datum == InlineDatum(reward_account)`. If `fee == 0`, no fee output
     is needed.
- **`spend`**: requires `is_authorized(owner, ...)`. Accounts never hold UTxOs at
  the script; this only lets the owner recover ADA sent by mistake to an address
  that uses the script as its payment part.
- **Any other purpose (`else`)**: fails.

### Fee formula

`rate = clamp(fee_bps, 0, MAX_FEE_BPS)` with `MAX_FEE_BPS = 1_000` (10%).
For `amount <= 0`, `fee = 0`; otherwise
`fee = ceil(amount * rate / 10_000) = (amount * rate + 9_999) / 10_000`.

There is no dust waiver: withdrawing 1 lovelace at `500` bps owes 1 lovelace.
Because Cardano enforces a minimum output value (~1 ADA), small withdrawals cost
about 1 ADA in practice. Rewards compound without being withdrawn, so waiting
costs nothing. In Conway, a stake credential's reward balance must be zero to
deregister, so closing an account while dust rewards sit in it requires
withdrawing them first (and paying the ~1 ADA minimum fee output); this costs
more than the dust but never blocks leaving. A zero withdrawal owes `0` and
requires no fee output.

The fee applies to every lovelace withdrawn from `reward_account`, not only
staking rewards (for example, any governance deposit refund credited to that
reward address).

## Transaction metadata (label `84445`)

Off-chain transactions attach auxiliary metadata under label `84445` so that
accounts can be discovered from the chain and operator moves leave a public
record. Every text string and byte string stays within Cardano's 64-byte
metadata limit, and fractional values are encoded as integer basis points
(`*_bps`, scaled by `10_000`) because CBOR metadata has no float type.

### `open` announcement

Attached to the owner's `open` transaction:

- `v`: `1` (schema version)
- `type`: `"open"`
- `owner_kind`: `"key"` or `"script"`
- `owner_hash`: 28-byte owner credential hash (bytes)
- `group`: UTF-8 pool group name (1–64 bytes)
- `treasury`: 29-byte enterprise or 57-byte base CIP-19 Shelley address (bytes)
- `fee_bps`: non-negative integer fee rate in basis points

Together with the active Settings NFT deployment, these fields suffice to derive
the account script and reward address.

### `rebalance` activity record

Attached to an operator's re-delegation transaction:

- `v`: `1`
- `type`: `"rebalance"`
- `account`: 28-byte account script hash (bytes)
- `from`: optional bech32 pool id (`pool1...`) left; omitted if previously undelegated
- `to`: bech32 pool id (`pool1...`) delegated to
- `epoch`: optional non-negative integer epoch when the operator submitted the move (used to enforce the `better_return` cool-down)
- `reason`: map with `code` and integer details:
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

Transaction metadata is unauthenticated: anyone can publish arbitrary data under
label `84445`. Discovery must strictly validate each payload, rebuild the
account script against the active Settings deployment, keep only accounts whose
derived stake credential is registered on chain, deduplicate by script hash, and
silently ignore malformed or unregistered entries without halting a run.

## Threats

| Threat | Check that stops it / worst case | Test (`on-chain/validators/account.ak`) |
|--------|----------------------------------|-----------------------------------------|
| Stolen operator key | Operator branch reads Settings, requires `!paused` and `stake_pool` in `groups[group]`, and rejects all non-pool certificates and withdrawals. **Worst case:** can re-delegate accounts only between pools already in their group until the admin replaces the operator or pauses Settings (both wait `apply_delay` + proposal window) or closes Settings immediately; damage is bounded by the worst listed pool in the group for affected epochs. | `fail_operator_delegate_pool_outside_group`, `fail_operator_delegate_pool_in_other_group`, `fail_operator_delegate_when_paused` |
| Stolen admin key | Owner paths never read Settings and `fee_bps` / `treasury` are fixed per account. **Worst case:** after `apply_delay` + proposal window, can install a hostile operator and replace every group with a hostile pool (e.g. 100% margin), redirecting future staking rewards until each owner closes their account and moves their ADA away; can also close Settings immediately and permanently (ending automation with no funds lost). Cannot move ADA, withdraw or redirect already-earned rewards, raise fees, or block exit. | `success_owner_unregister_without_settings`, `success_owner_publish_when_paused`, `fail_operator_pending_next_settings_not_active` |
| Operator tries vote delegation, registration, deregistration, governance/pool certs, or withdrawal | Operator branch matches only `DelegateCredential` + `DelegateBlockProduction`; `withdraw` allows only `owner` | `fail_operator_delegate_vote`, `fail_operator_delegate_both`, `fail_operator_register`, `fail_operator_register_and_delegate`, `fail_operator_unregister`, `fail_operator_register_drep`, `fail_operator_register_pool`, `fail_operator_withdraw` |
| Fake or displaced Settings UTxO as reference input | `settings.read` requires both `has_nft_strict` with fixed `(settings_policy, settings_token_name)` parameters and `payment_credential == Script(settings_policy)` | `fail_operator_wrong_settings_nft`, `fail_operator_wrong_settings_token_name`, `fail_operator_settings_nft_with_extra_token`, `fail_operator_settings_at_non_script_address`, `fail_operator_missing_settings` |
| Pause or closed Settings traps owner | Owner `publish` branch and all of `withdraw` never read Settings | `success_owner_unregister_without_settings`, `success_owner_publish_when_paused`, `success_owner_paths_ignore_settings_at_non_script_address`, `success_withdraw_with_exact_fee` |
| Fee double satisfaction across accounts in one tx | Fee output must carry `InlineDatum(reward_account)` | `fail_withdraw_fee_wrong_account_tag`, `fail_withdraw_fee_untagged`, `fail_two_key_owner_accounts_cannot_share_fee_output`, `success_two_accounts_cannot_share_single_fee_output` |
| Excessive `fee_bps` blocks withdrawals | `calculate_fee` clamps `fee_bps` to `1_000` (10%); zero withdrawal needs no output | `success_withdraw_fee_bps_clamped`, `success_withdraw_zero_without_fee_output` |
| Script owner's single withdrawal authorises several accounts | **Not stopped by `account`**: `is_authorized` checks tx-wide presence of `owner` in `tx.withdrawals` (withdraw-0). The owner script itself must constrain tx certificates/withdrawals; each withdrawing account still owes its own tagged fee output. | `success_script_owner_authorises_two_accounts_with_separate_fees`, `fail_script_owner_withdraw_without_owner_withdrawal` |

## Limits and non-goals

- No per-user custom pool whitelists on-chain; accounts follow a curated `group`.
- No DAO governance; Settings is admin-controlled with `apply_delay`. Pausing
  and rotating the operator are Settings updates and wait for `apply_delay`; only
  closing Settings is immediate and permanent.
- No pooled liquidity; ADA stays at each user's own address.
- A live operator can still pick the worst-performing pool within the allowed
  `group` until the admin removes it or the owner exits (closes the account and
  moves the ADA away).
- `contracts-library-aiken` is pre-release and unaudited, and its `authorization`
  module is experimental.

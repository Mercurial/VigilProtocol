use aiken/collection/list
use aiken/collection/pairs
use aiken/math
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Lovelace, PolicyId}
use cardano/certificate.{
  AlwaysAbstain, Certificate, DelegateBlockProduction, DelegateBoth,
  DelegateCredential, DelegateVote, RegisterAndDelegateCredential,
  RegisterCredential, UnregisterCredential,
}
use cardano/governance
use cardano/script_context.{Minting, ScriptContext}
use cardano/transaction.{
  Datum, DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference,
  Transaction, placeholder,
}
use contracts_library/authorization.{is_authorized}
use contracts_library/settings/types.{SettingsDatum}
use vigil/settings.{Config, VigilSettings}

/// Maximum protocol fee rate in basis points (10%).
pub const max_fee_bps: Int = 1_000

const bps_denominator: Int = 10_000

/// Fee owed on a reward withdrawal, clamped to `[0, max_fee_bps]` and rounded up.
pub fn calculate_fee(amount: Lovelace, fee_bps: Int) -> Lovelace {
  if amount <= 0 {
    0
  } else {
    let rate = math.clamp(fee_bps, min: 0, max: max_fee_bps)
    ( amount * rate + bps_denominator - 1 ) / bps_denominator
  }
}

/// Non-custodial staking script for a single Vigil account.
/// The owner has unrestricted control over the stake credential; the configured
/// Vigil operator may only re-delegate stake to a pool in the account's group.
validator account(
  owner: Credential,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  group: ByteArray,
  fee_bps: Int,
  treasury: Address,
) {
  publish(_redeemer: Data, certificate: Certificate, tx: Transaction) {
    // Owner branch never reads Settings so pause or closure cannot block exit.
    if is_authorized(owner, tx.extra_signatories, tx.withdrawals) {
      True
    } else {
      when certificate is {
        DelegateCredential {
          delegate: DelegateBlockProduction { stake_pool },
          ..
        } -> {
          let config = settings.read(tx, settings_policy, settings_token_name)
          and {
            !config.paused,
            is_authorized(config.operator, tx.extra_signatories, tx.withdrawals),
            when pairs.get_first(config.groups, group) is {
              Some(pools) -> list.has(pools, stake_pool)
              None -> False
            },
          }
        }
        _ -> False
      }
    }
  }

  withdraw(_redeemer: Data, reward_account: Credential, tx: Transaction) {
    // Never reads Settings: rewards remain withdrawable regardless of admin state.
    and {
      is_authorized(owner, tx.extra_signatories, tx.withdrawals),
      {
        let amount = pairs.expect_get_first(tx.withdrawals, reward_account)
        let fee = calculate_fee(amount, fee_bps)
        fee == 0 || // Tag with this account's credential so one output cannot satisfy
        // fees for several accounts withdrawing in the same transaction.
        {
          let expected_datum = InlineDatum(reward_account)
          list.any(
            tx.outputs,
            fn(output) {
              and {
                output.address == treasury,
                assets.lovelace_of(output.value) >= fee,
                output.datum == expected_datum,
              }
            },
          )
        }
      },
    }
  }

  // Rescue path: ADA sent by mistake to an address that uses this script as its
  // payment part can be recovered by the owner.
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    _input: OutputReference,
    tx: Transaction,
  ) {
    is_authorized(owner, tx.extra_signatories, tx.withdrawals)
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

const owner_vkh = #"11111111111111111111111111111111111111111111111111111111"

const operator_vkh = #"22222222222222222222222222222222222222222222222222222222"

const stranger_vkh = #"33333333333333333333333333333333333333333333333333333333"

const treasury_vkh = #"44444444444444444444444444444444444444444444444444444444"

const treasury_stake_vkh =
  #"44444444444444444444444444444444444444444444444444444445"

const other_vkh = #"55555555555555555555555555555555555555555555555555555555"

const owner_script_hash =
  #"66666666666666666666666666666666666666666666666666666666"

const operator_script_hash =
  #"66666666666666666666666666666666666666666666666666666667"

const account_hash = #"77777777777777777777777777777777777777777777777777777777"

const other_account_hash =
  #"77777777777777777777777777777777777777777777777777777778"

const settings_policy_id =
  #"88888888888888888888888888888888888888888888888888888888"

const other_policy_id =
  #"88888888888888888888888888888888888888888888888888888889"

const settings_token = "settings"

const pool_a1 = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const pool_a2 = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab"

const pool_b1 = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const pool_outside = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const group_a = "core"

const group_b = "eco"

const default_fee_bps = 500

const mock_tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

fn key_owner() -> Credential {
  VerificationKey(owner_vkh)
}

fn script_owner() -> Credential {
  Script(owner_script_hash)
}

fn test_account() -> Credential {
  Script(account_hash)
}

fn other_account() -> Credential {
  Script(other_account_hash)
}

fn treasury_address() -> Address {
  address.from_verification_key(treasury_vkh)
    |> address.with_delegation_key(treasury_stake_vkh)
}

fn default_config(paused: Bool) -> Config {
  Config {
    operator: VerificationKey(operator_vkh),
    paused,
    groups: [Pair(group_a, [pool_a1, pool_a2]), Pair(group_b, [pool_b1])],
  }
}

fn mock_settings_ref(
  policy: PolicyId,
  token_name: AssetName,
  config: Config,
) -> Input {
  let current: Data = VigilSettings { config }
  Input {
    output_reference: OutputReference {
      transaction_id: mock_tx_id,
      output_index: 9,
    },
    output: Output {
      address: address.from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn with_vigil_settings(tx: Transaction, config: Config) -> Transaction {
  Transaction {
    ..tx,
    reference_inputs: [
      mock_settings_ref(settings_policy_id, settings_token, config),
    ],
  }
}

fn make_output(addr: Address, lovelace: Lovelace, datum: Datum) -> Output {
  Output {
    address: addr,
    value: assets.from_lovelace(lovelace),
    datum,
    reference_script: None,
  }
}

fn fee_output(lovelace: Lovelace, tag: Credential) -> Output {
  make_output(treasury_address(), lovelace, InlineDatum(tag))
}

fn pool_cert(stake_pool: ByteArray) -> Certificate {
  DelegateCredential {
    credential: test_account(),
    delegate: DelegateBlockProduction { stake_pool },
  }
}

fn run_publish(
  owner: Credential,
  group: ByteArray,
  cert: Certificate,
  tx: Transaction,
) -> Bool {
  account.publish(
    owner,
    settings_policy_id,
    settings_token,
    group,
    default_fee_bps,
    treasury_address(),
    Void,
    cert,
    tx,
  )
}

fn run_withdraw(
  owner: Credential,
  fee_bps: Int,
  reward_account: Credential,
  tx: Transaction,
) -> Bool {
  account.withdraw(
    owner,
    settings_policy_id,
    settings_token,
    group_a,
    fee_bps,
    treasury_address(),
    Void,
    reward_account,
    tx,
  )
}

// --- Owner publish (no Settings required) ---

test success_owner_register_without_settings() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_vkh] }
  let cert = RegisterCredential { credential: test_account(), deposit: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

test success_owner_delegate_outside_group_without_settings() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_vkh] }
  run_publish(key_owner(), group_a, pool_cert(pool_outside), tx)
}

test success_owner_delegate_vote_without_settings() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_vkh] }
  let cert = DelegateCredential {
    credential: test_account(),
    delegate: DelegateVote { delegate_representative: AlwaysAbstain },
  }
  run_publish(key_owner(), group_a, cert, tx)
}

test success_owner_unregister_without_settings() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_vkh] }
  let cert = UnregisterCredential { credential: test_account(), refund: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

test success_owner_publish_when_paused() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_vkh] }
    |> with_vigil_settings(default_config(True))
  let cert = UnregisterCredential { credential: test_account(), refund: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

test success_owner_register_drep_without_settings() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_vkh] }
  let cert = certificate.RegisterDelegateRepresentative {
    delegate_representative: test_account(),
    deposit: 500_000_000,
  }
  run_publish(key_owner(), group_a, cert, tx)
}

fn settings_ref_raw(datum: Datum) -> Input {
  let real = mock_settings_ref(
    settings_policy_id,
    settings_token,
    default_config(False),
  )
  Input { ..real, output: Output { ..real.output, datum } }
}

test success_owner_publish_ignores_malformed_settings() {
  let garbage: Data = [1, 2, 3]
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    reference_inputs: [
      settings_ref_raw(InlineDatum(garbage)),
      settings_ref_raw(NoDatum),
    ],
  }
  and {
    run_publish(key_owner(), group_a, pool_cert(pool_outside), tx),
    run_publish(
      key_owner(),
      group_a,
      UnregisterCredential { credential: test_account(), refund: Never },
      tx,
    ),
  }
}

test success_owner_paths_ignore_settings_at_non_script_address() {
  let real = mock_settings_ref(
    settings_policy_id,
    settings_token,
    default_config(False),
  )
  let moved = Input {
    ..real,
    output: Output {
      ..real.output,
      address: address.from_verification_key(stranger_vkh),
    },
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, test_account())],
    reference_inputs: [moved],
  }
  and {
    run_publish(key_owner(), group_a, pool_cert(pool_outside), tx),
    run_withdraw(key_owner(), default_fee_bps, test_account(), tx),
  }
}

test fail_key_owner_rejected_with_script_withdrawal_same_bytes() fail {
  let tx = Transaction {
    ..placeholder,
    withdrawals: [Pair(Script(owner_vkh), 0)],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_outside), tx)
}

// --- Operator publish ---

test success_operator_delegate_in_group() {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test success_script_operator_delegate_in_group() {
  let op_script = Script(operator_script_hash)
  let config = Config { ..default_config(False), operator: op_script }
  let tx = Transaction { ..placeholder, withdrawals: [Pair(op_script, 0)] }
    |> with_vigil_settings(config)
  run_publish(key_owner(), group_a, pool_cert(pool_a2), tx)
}

test fail_script_operator_rejected_with_key_signature_same_bytes() fail {
  let cfg = Config {
    ..default_config(False),
    operator: Script(operator_script_hash),
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_script_hash],
  }
    |> with_vigil_settings(cfg)
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_delegate_pool_outside_group() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  run_publish(key_owner(), group_a, pool_cert(pool_outside), tx)
}

test fail_operator_delegate_pool_in_other_group() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  run_publish(key_owner(), group_a, pool_cert(pool_b1), tx)
}

test fail_operator_delegate_unknown_group() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  run_publish(key_owner(), "unknown", pool_cert(pool_a1), tx)
}

test fail_operator_empty_group_list() fail {
  let cfg = Config { ..default_config(False), groups: [Pair(group_a, [])] }
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(cfg)
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

// Pins current behaviour: `pairs.get_first` reads the first matching group entry.
test success_operator_duplicate_group_key_uses_first_entry() {
  let cfg = Config {
    ..default_config(False),
    groups: [Pair(group_a, [pool_outside]), Pair(group_a, [pool_a1])],
  }
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(cfg)
  and {
    run_publish(key_owner(), group_a, pool_cert(pool_outside), tx),
    !run_publish(key_owner(), group_a, pool_cert(pool_a1), tx),
  }
}

test fail_operator_delegate_when_paused() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(True))
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_without_signature() fail {
  let tx = placeholder |> with_vigil_settings(default_config(False))
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_missing_settings() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_wrong_settings_nft() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [
      mock_settings_ref(other_policy_id, settings_token, default_config(False)),
    ],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_wrong_settings_token_name() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [
      mock_settings_ref(settings_policy_id, "other", default_config(False)),
    ],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

fn ada_only_ref() -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: mock_tx_id,
      output_index: 1,
    },
    output: Output {
      address: address.from_script(settings_policy_id),
      value: assets.from_lovelace(5_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

test success_operator_settings_found_after_other_refs() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [
      ada_only_ref(),
      mock_settings_ref(
        other_policy_id,
        settings_token,
        Config {
          ..default_config(False),
          operator: VerificationKey(stranger_vkh),
        },
      ),
      mock_settings_ref(
        settings_policy_id,
        settings_token,
        default_config(False),
      ),
    ],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_lookalike_settings_before_real() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [stranger_vkh],
    reference_inputs: [
      mock_settings_ref(
        other_policy_id,
        settings_token,
        Config {
          ..default_config(False),
          operator: VerificationKey(stranger_vkh),
        },
      ),
      mock_settings_ref(
        settings_policy_id,
        settings_token,
        default_config(False),
      ),
    ],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_settings_nft_with_extra_token() fail {
  let real = mock_settings_ref(
    settings_policy_id,
    settings_token,
    default_config(False),
  )
  let polluted = Input {
    ..real,
    output: Output {
      ..real.output,
      value: real.output.value |> assets.add(other_policy_id, "x", 1),
    },
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [polluted],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_settings_at_non_script_address() fail {
  let real = mock_settings_ref(
    settings_policy_id,
    settings_token,
    default_config(False),
  )
  let moved = Input {
    ..real,
    output: Output {
      ..real.output,
      address: address.from_verification_key(stranger_vkh),
    },
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [moved],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_settings_at_other_script_address() fail {
  let real = mock_settings_ref(
    settings_policy_id,
    settings_token,
    default_config(False),
  )
  let moved = Input {
    ..real,
    output: Output {
      ..real.output,
      address: address.from_script(other_policy_id),
    },
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [moved],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_settings_at_key_address_with_policy_bytes() fail {
  let real = mock_settings_ref(
    settings_policy_id,
    settings_token,
    default_config(False),
  )
  let moved = Input {
    ..real,
    output: Output {
      ..real.output,
      address: address.from_verification_key(settings_policy_id),
    },
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [moved],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_malformed_settings_datum() fail {
  let garbage: Data = [1, 2, 3]
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [settings_ref_raw(InlineDatum(garbage))],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

fn pending_ref() -> Input {
  let current: Data = VigilSettings { config: default_config(False) }
  let next: Data = VigilSettings {
    config: Config {
      operator: VerificationKey(stranger_vkh),
      paused: False,
      groups: [Pair(group_a, [pool_outside])],
    },
  }
  settings_ref_raw(
    InlineDatum(
      SettingsDatum { current, next: Some(next), next_apply: Some(0) },
    ),
  )
}

test fail_operator_pending_next_settings_not_active() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [stranger_vkh],
    reference_inputs: [pending_ref()],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_outside), tx)
}

test success_operator_current_settings_active_while_pending() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    reference_inputs: [pending_ref()],
  }
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_delegate_vote() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = DelegateCredential {
    credential: test_account(),
    delegate: DelegateVote { delegate_representative: AlwaysAbstain },
  }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_operator_delegate_both() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = DelegateCredential {
    credential: test_account(),
    delegate: DelegateBoth {
      stake_pool: pool_a1,
      delegate_representative: AlwaysAbstain,
    },
  }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_operator_register() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = RegisterCredential { credential: test_account(), deposit: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_operator_register_and_delegate() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = RegisterAndDelegateCredential {
    credential: test_account(),
    delegate: DelegateBlockProduction { stake_pool: pool_a1 },
    deposit: 2_000_000,
  }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_operator_unregister() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = UnregisterCredential { credential: test_account(), refund: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

fn operator_live_tx() -> Transaction {
  Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(default_config(False))
}

test fail_operator_register_drep() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.RegisterDelegateRepresentative {
      delegate_representative: test_account(),
      deposit: 500_000_000,
    },
    operator_live_tx(),
  )
}

test fail_operator_update_drep() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.UpdateDelegateRepresentative {
      delegate_representative: test_account(),
    },
    operator_live_tx(),
  )
}

test fail_operator_unregister_drep() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.UnregisterDelegateRepresentative {
      delegate_representative: test_account(),
      refund: 500_000_000,
    },
    operator_live_tx(),
  )
}

test fail_operator_register_pool() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.RegisterStakePool { stake_pool: pool_a1, vrf: pool_a1 },
    operator_live_tx(),
  )
}

test fail_operator_retire_pool() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.RetireStakePool { stake_pool: pool_a1, at_epoch: 1 },
    operator_live_tx(),
  )
}

test fail_operator_authorize_committee_proxy() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.AuthorizeConstitutionalCommitteeProxy {
      constitutional_committee_member: test_account(),
      proxy: VerificationKey(operator_vkh),
    },
    operator_live_tx(),
  )
}

test fail_operator_retire_committee() fail {
  run_publish(
    key_owner(),
    group_a,
    certificate.RetireFromConstitutionalCommittee {
      constitutional_committee_member: test_account(),
    },
    operator_live_tx(),
  )
}

test success_operator_delegate_with_large_settings_datum() {
  let pools = list.repeat(pool_outside, 39) |> list.concat([pool_a1])
  let filler = list.repeat(Pair("filler", pools), 9)
  let big_config = Config {
    operator: VerificationKey(operator_vkh),
    paused: False,
    groups: list.concat(filler, [Pair(group_a, pools)]),
  }
  let tx = Transaction { ..placeholder, extra_signatories: [operator_vkh] }
    |> with_vigil_settings(big_config)
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_operator_withdraw() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, test_account())],
  }
    |> with_vigil_settings(default_config(False))
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

// --- Stranger fails everything ---

test fail_stranger_register() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [stranger_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = RegisterCredential { credential: test_account(), deposit: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_stranger_delegate_in_group() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [stranger_vkh] }
    |> with_vigil_settings(default_config(False))
  run_publish(key_owner(), group_a, pool_cert(pool_a1), tx)
}

test fail_stranger_delegate_vote() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [stranger_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = DelegateCredential {
    credential: test_account(),
    delegate: DelegateVote { delegate_representative: AlwaysAbstain },
  }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_stranger_unregister() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [stranger_vkh] }
    |> with_vigil_settings(default_config(False))
  let cert = UnregisterCredential { credential: test_account(), refund: Never }
  run_publish(key_owner(), group_a, cert, tx)
}

test fail_stranger_withdraw() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [stranger_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, test_account())],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_operator_and_stranger_cannot_withdraw() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [operator_vkh, stranger_vkh],
    withdrawals: [Pair(test_account(), 1_000_000)],
    outputs: [fee_output(50_000, test_account())],
  }
    |> with_vigil_settings(default_config(False))
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

// --- Withdraw and fee rules ---

test success_calculate_fee_boundaries() {
  and {
    calculate_fee(0, 500) == 0,
    calculate_fee(1, 500) == 1,
    calculate_fee(20, 500) == 1,
    calculate_fee(21, 500) == 2,
    calculate_fee(100_000_000, 500) == 5_000_000,
    calculate_fee(100_000_001, 500) == 5_000_001,
    calculate_fee(100_000_000, 5_000) == 10_000_000,
    calculate_fee(100_000_000, 0) == 0,
    calculate_fee(100_000_000, -100) == 0,
  }
}

test success_calculate_fee_large_and_negative_inputs() {
  and {
    calculate_fee(1, 1) == 1,
    calculate_fee(19, 500) == 1,
    calculate_fee(45_000_000_000_000_000, 500) == 2_250_000_000_000_000,
    calculate_fee(45_000_000_000_000_000, 99_999_999_999_999_999_999_999) == 4_500_000_000_000_000,
    calculate_fee(-5, 500) == 0,
    calculate_fee(1_000_000, -1) == 0,
  }
}

test success_withdraw_with_exact_fee() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, test_account())],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_missing_fee_output() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_underpaid_fee() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(4_999_999, test_account())],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_fee_split_across_two_outputs() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 1_000_000)],
    outputs: [
      fee_output(25_000, test_account()),
      fee_output(25_000, test_account()),
    ],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test success_withdraw_fee_output_with_extra_token_and_ref_script() {
  let base = fee_output(50_000, test_account())
  let extra = Output {
    ..base,
    value: base.value |> assets.add(other_policy_id, "junk", 1_000),
    reference_script: Some(account_hash),
  }
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 1_000_000)],
    outputs: [extra],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_fee_wrong_address() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [
      make_output(
        address.from_verification_key(other_vkh),
        5_000_000,
        InlineDatum(test_account()),
      ),
    ],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_fee_wrong_stake_part() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [
      make_output(
        address.from_verification_key(treasury_vkh),
        5_000_000,
        InlineDatum(test_account()),
      ),
    ],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_fee_untagged() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [make_output(treasury_address(), 5_000_000, NoDatum)],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_fee_datum_hash_not_inline() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [make_output(treasury_address(), 5_000_000, DatumHash(mock_tx_id))],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_fee_wrong_account_tag() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, other_account())],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_two_key_owner_accounts_cannot_share_fee_output() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [
      Pair(test_account(), 1_000_000),
      Pair(other_account(), 1_000_000),
    ],
    outputs: [fee_output(100_000, test_account())],
  }
  run_withdraw(key_owner(), default_fee_bps, other_account(), tx)
}

test success_withdraw_rounds_up_one_lovelace() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 1)],
    outputs: [fee_output(1, test_account())],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test fail_withdraw_rounds_up_one_lovelace_unpaid() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 1)],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test success_withdraw_zero_without_fee_output() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 0)],
  }
  run_withdraw(key_owner(), default_fee_bps, test_account(), tx)
}

test success_withdraw_zero_fee_bps_without_fee_output() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 1_000_000_000_000)],
  }
  run_withdraw(key_owner(), 0, test_account(), tx)
}

// Pins current behaviour: negative fee_bps clamps to zero and needs no fee output.
test success_withdraw_negative_fee_bps_without_fee_output() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 1_000_000_000_000)],
  }
  run_withdraw(key_owner(), -500, test_account(), tx)
}

test success_withdraw_fee_bps_clamped() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(10_000_000, test_account())],
  }
  run_withdraw(key_owner(), 5_000, test_account(), tx)
}

test fail_withdraw_fee_bps_clamped_underpaid() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh],
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(9_999_999, test_account())],
  }
  run_withdraw(key_owner(), 5_000, test_account(), tx)
}

// --- Script credential as owner & multi-account transactions ---

test success_script_owner_publish() {
  let tx = Transaction { ..placeholder, withdrawals: [Pair(script_owner(), 0)] }
  let cert = UnregisterCredential { credential: test_account(), refund: Never }
  run_publish(script_owner(), group_a, cert, tx)
}

test fail_script_owner_publish_without_withdrawal() fail {
  let cert = UnregisterCredential { credential: test_account(), refund: Never }
  run_publish(script_owner(), group_a, cert, placeholder)
}

test fail_script_owner_rejected_with_key_signature_same_bytes() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_script_hash] }
  run_publish(script_owner(), group_a, pool_cert(pool_outside), tx)
}

test success_script_owner_publish_and_withdraw_ignore_malformed_settings() {
  let garbage: Data = [1, 2, 3]
  let tx = Transaction {
    ..placeholder,
    withdrawals: [Pair(script_owner(), 0), Pair(test_account(), 1_000_000)],
    outputs: [fee_output(50_000, test_account())],
    reference_inputs: [settings_ref_raw(InlineDatum(garbage))],
  }
  and {
    run_publish(
      script_owner(),
      group_a,
      UnregisterCredential { credential: test_account(), refund: Never },
      tx,
    ),
    run_withdraw(script_owner(), default_fee_bps, test_account(), tx),
  }
}

test success_script_owner_withdraw() {
  let tx = Transaction {
    ..placeholder,
    withdrawals: [Pair(script_owner(), 0), Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, test_account())],
  }
  run_withdraw(script_owner(), default_fee_bps, test_account(), tx)
}

test fail_script_owner_withdraw_without_owner_withdrawal() fail {
  let tx = Transaction {
    ..placeholder,
    withdrawals: [Pair(test_account(), 100_000_000)],
    outputs: [fee_output(5_000_000, test_account())],
  }
  run_withdraw(script_owner(), default_fee_bps, test_account(), tx)
}

test success_script_owner_authorises_two_accounts_with_separate_fees() {
  let tx = Transaction {
    ..placeholder,
    withdrawals: [
      Pair(script_owner(), 0),
      Pair(test_account(), 100_000_000),
      Pair(other_account(), 100_000_000),
    ],
    outputs: [
      fee_output(5_000_000, test_account()),
      fee_output(5_000_000, other_account()),
    ],
  }
  run_withdraw(script_owner(), default_fee_bps, test_account(), tx) && run_withdraw(
    script_owner(),
    default_fee_bps,
    other_account(),
    tx,
  )
}

test success_two_accounts_cannot_share_single_fee_output() {
  let tx = Transaction {
    ..placeholder,
    withdrawals: [
      Pair(script_owner(), 0),
      Pair(test_account(), 100_000_000),
      Pair(other_account(), 100_000_000),
    ],
    outputs: [fee_output(10_000_000, test_account())],
  }
  run_withdraw(script_owner(), default_fee_bps, test_account(), tx) && !run_withdraw(
    script_owner(),
    default_fee_bps,
    other_account(),
    tx,
  )
}

// --- Rescue of ADA sent to the script as a payment address ---

fn run_spend(owner: Credential, tx: Transaction) -> Bool {
  account.spend(
    owner,
    settings_policy_id,
    settings_token,
    group_a,
    default_fee_bps,
    treasury_address(),
    None,
    Void,
    OutputReference { transaction_id: mock_tx_id, output_index: 0 },
    tx,
  )
}

test success_owner_spend_rescue() {
  run_spend(
    key_owner(),
    Transaction { ..placeholder, extra_signatories: [owner_vkh] },
  )
}

test fail_operator_spend() fail {
  run_spend(
    key_owner(),
    Transaction { ..placeholder, extra_signatories: [operator_vkh] }
      |> with_vigil_settings(default_config(False)),
  )
}

test fail_stranger_spend() fail {
  run_spend(
    key_owner(),
    Transaction { ..placeholder, extra_signatories: [stranger_vkh] },
  )
}

// --- Unsupported script purpose ---

test fail_other_purpose() fail {
  let ctx = ScriptContext {
    transaction: placeholder,
    redeemer: Void,
    info: Minting(settings_policy_id),
  }
  account.else(
    key_owner(),
    settings_policy_id,
    settings_token,
    group_a,
    default_fee_bps,
    treasury_address(),
    ctx,
  )
}

test fail_voting_purpose_even_with_owner_and_operator() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [owner_vkh, operator_vkh],
  }
    |> with_vigil_settings(default_config(False))
  let ctx = ScriptContext {
    transaction: tx,
    redeemer: Void,
    info: script_context.Voting(
      governance.DelegateRepresentative(test_account()),
    ),
  }
  account.else(
    key_owner(),
    settings_policy_id,
    settings_token,
    group_a,
    default_fee_bps,
    treasury_address(),
    ctx,
  )
}

use cardano/address.{VerificationKey, from_script}
use cardano/assets.{add, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/typed.{validate_datum}
use contracts_library/settings/types.{SettingsDatum}
use vigil/settings.{Config, VigilSettings}

const policy = #"88888888888888888888888888888888888888888888888888888888"

const other_policy = #"88888888888888888888888888888888888888888888888888888889"

const token_name = "settings"

const operator_vkh = #"22222222222222222222222222222222222222222222222222222222"

const pool_a = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

fn sample_config() -> Config {
  Config {
    operator: VerificationKey(operator_vkh),
    paused: False,
    groups: [Pair("core", [pool_a])],
  }
}

fn settings_ref(
  nft_policy: ByteArray,
  nft_name: ByteArray,
  current: Data,
) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: Output {
      address: from_script(nft_policy),
      value: from_lovelace(2_000_000) |> add(nft_policy, nft_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

test success_vigil_settings_satisfies_typed_predicate() {
  let current: Data = VigilSettings { config: sample_config() }
  validate_datum(current)
}

test success_read_settings() {
  let expected = sample_config()
  let current: Data = VigilSettings { config: expected }
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [settings_ref(policy, token_name, current)],
  }
  settings.read(tx, policy, token_name) == expected
}

test fail_read_settings_missing() fail {
  settings.read(placeholder, policy, token_name) == sample_config()
}

test fail_read_settings_wrong_nft() fail {
  let current: Data = VigilSettings { config: sample_config() }
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [settings_ref(other_policy, token_name, current)],
  }
  settings.read(tx, policy, token_name) == sample_config()
}

test fail_read_settings_unwrapped_datum() fail {
  let current: Data = sample_config()
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [settings_ref(policy, token_name, current)],
  }
  settings.read(tx, policy, token_name) == sample_config()
}

test fail_read_settings_no_datum() fail {
  let ref_in = Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: Output {
      address: from_script(policy),
      value: from_lovelace(2_000_000) |> add(policy, token_name, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
  let tx = Transaction { ..placeholder, reference_inputs: [ref_in] }
  settings.read(tx, policy, token_name) == sample_config()
}

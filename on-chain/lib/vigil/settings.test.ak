use aiken/builtin.{constr_data, i_data}
use aiken/interval
use cardano/address.{
  Address, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{add, from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/reference.{reference_mint, reference_spend}
use contracts_library/settings/typed.{validate_datum}
use contracts_library/settings/types.{
  Apply, Burn, Close, Mint, MintRedeemer, Propose, SettingsDatum, SpendRedeemer,
}
use vigil/settings.{Config, VigilSettings}

const policy = #"88888888888888888888888888888888888888888888888888888888"

const other_policy = #"88888888888888888888888888888888888888888888888888888889"

const token_name = "settings"

const operator_vkh = #"22222222222222222222222222222222222222222222222222222222"

const pool_a = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const cl_delay = 1000

const cl_now = 1500

const cl_window = 1000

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

test fail_read_settings_non_script_address() fail {
  let current: Data = VigilSettings { config: sample_config() }
  let ref_in = settings_ref(policy, token_name, current)
  let moved = Input {
    ..ref_in,
    output: Output {
      ..ref_in.output,
      address: from_verification_key(operator_vkh),
    },
  }
  let tx = Transaction { ..placeholder, reference_inputs: [moved] }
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

// --- ContractsLibrary Settings invariants Vigil relies on ---

fn cl_seed_ref() -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: 0 }
}

fn cl_settings_ref() -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: 1 }
}

fn cl_val_a() -> Data {
  constr_data(0, [i_data(1)])
}

fn cl_val_next() -> Data {
  constr_data(0, [i_data(2)])
}

fn cl_cur(d: Data) -> SettingsDatum {
  SettingsDatum { current: d, next: None, next_apply: None }
}

fn cl_proposed() -> SettingsDatum {
  SettingsDatum {
    current: cl_val_a(),
    next: Some(cl_val_next()),
    next_apply: Some(cl_now + cl_window + cl_delay),
  }
}

fn cl_ripe() -> SettingsDatum {
  SettingsDatum {
    current: cl_val_a(),
    next: Some(cl_val_next()),
    next_apply: Some(cl_now),
  }
}

fn cl_key_address() -> Address {
  from_verification_key(operator_vkh)
}

fn cl_out_at(addr: Address, d: SettingsDatum) -> Output {
  Output {
    address: addr,
    value: from_lovelace(2_000_000) |> add(policy, token_name, 1),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn cl_settings_input(d: SettingsDatum) -> Input {
  Input {
    output_reference: cl_settings_ref(),
    output: cl_out_at(from_script(policy), d),
  }
}

fn cl_seed_input() -> Input {
  Input {
    output_reference: cl_seed_ref(),
    output: Output {
      address: cl_key_address(),
      value: from_lovelace(5_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

fn cl_tx(
  inputs: List<Input>,
  outputs: List<Output>,
  mint: assets.Assets,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    mint,
    validity_range: interval.between(cl_now, cl_now + cl_window),
    extra_signatories: [operator_vkh],
  }
}

fn cl_spend(redeemer: SpendRedeemer, d: SettingsDatum, tx: Transaction) -> Bool {
  reference_spend(
    VerificationKey(operator_vkh),
    VerificationKey(operator_vkh),
    cl_delay,
    Some(d),
    redeemer,
    cl_settings_ref(),
    tx,
    validate_datum,
  )
}

fn cl_mint(redeemer: MintRedeemer, tx: Transaction) -> Bool {
  reference_mint(
    cl_seed_ref(),
    VerificationKey(operator_vkh),
    token_name,
    redeemer,
    policy,
    tx,
    validate_datum,
  )
}

fn cl_spend_to(
  redeemer: SpendRedeemer,
  d_in: SettingsDatum,
  out: Output,
) -> Bool {
  cl_spend(redeemer, d_in, cl_tx([cl_settings_input(d_in)], [out], assets.zero))
}

fn cl_launch_tx(out: Output, mint: assets.Assets) -> Transaction {
  cl_tx([cl_seed_input()], [out], mint)
}

test success_settings_valid_launch_update_close() {
  let close_tx = cl_tx(
    [cl_settings_input(cl_cur(cl_val_a()))],
    [],
    from_asset(policy, token_name, -1),
  )
  and {
    cl_mint(
      Mint { out_ix: 0 },
      cl_launch_tx(
        cl_out_at(from_script(policy), cl_cur(cl_val_a())),
        from_asset(policy, token_name, 1),
      ),
    ),
    cl_spend_to(
      Propose { out_ix: 0 },
      cl_cur(cl_val_a()),
      cl_out_at(from_script(policy), cl_proposed()),
    ),
    cl_spend_to(
      Apply { out_ix: 0 },
      cl_ripe(),
      cl_out_at(from_script(policy), cl_cur(cl_val_next())),
    ),
    cl_spend(Close, cl_cur(cl_val_a()), close_tx),
    cl_mint(Burn, close_tx),
  }
}

test fail_settings_close_without_burn() fail {
  cl_spend_to(
    Close,
    cl_cur(cl_val_a()),
    cl_out_at(cl_key_address(), cl_cur(cl_val_next())),
  )
}

test fail_settings_close_with_positive_mint() fail {
  let tx = cl_tx(
    [cl_settings_input(cl_cur(cl_val_a()))],
    [cl_out_at(cl_key_address(), cl_cur(cl_val_next()))],
    from_asset(policy, "other", 1),
  )
  cl_spend(Close, cl_cur(cl_val_a()), tx)
}

test fail_settings_propose_to_key_address() fail {
  cl_spend_to(
    Propose { out_ix: 0 },
    cl_cur(cl_val_a()),
    cl_out_at(cl_key_address(), cl_proposed()),
  )
}

test fail_settings_apply_to_key_address() fail {
  cl_spend_to(
    Apply { out_ix: 0 },
    cl_ripe(),
    cl_out_at(cl_key_address(), cl_cur(cl_val_next())),
  )
}

test fail_settings_propose_to_other_script() fail {
  cl_spend_to(
    Propose { out_ix: 0 },
    cl_cur(cl_val_a()),
    cl_out_at(from_script(other_policy), cl_proposed()),
  )
}

test fail_settings_propose_detaches_nft() fail {
  let cont = Output {
    ..cl_out_at(from_script(policy), cl_proposed()),
    value: from_lovelace(2_000_000),
  }
  cl_spend(
    Propose { out_ix: 0 },
    cl_cur(cl_val_a()),
    cl_tx(
      [cl_settings_input(cl_cur(cl_val_a()))],
      [cont, cl_out_at(cl_key_address(), cl_cur(cl_val_next()))],
      assets.zero,
    ),
  )
}

test fail_settings_mint_without_seed() fail {
  cl_mint(
    Mint { out_ix: 0 },
    cl_tx(
      [],
      [cl_out_at(from_script(policy), cl_cur(cl_val_a()))],
      from_asset(policy, token_name, 1),
    ),
  )
}

test fail_settings_mint_quantity_two() fail {
  cl_mint(
    Mint { out_ix: 0 },
    cl_launch_tx(
      cl_out_at(from_script(policy), cl_cur(cl_val_a())),
      from_asset(policy, token_name, 2),
    ),
  )
}

test fail_settings_mint_second_token_name() fail {
  cl_mint(
    Mint { out_ix: 0 },
    cl_launch_tx(
      cl_out_at(from_script(policy), cl_cur(cl_val_a())),
      from_asset(policy, token_name, 1) |> add(policy, "other", 1),
    ),
  )
}

test fail_settings_mint_to_key_address() fail {
  cl_mint(
    Mint { out_ix: 0 },
    cl_launch_tx(
      cl_out_at(cl_key_address(), cl_cur(cl_val_a())),
      from_asset(policy, token_name, 1),
    ),
  )
}

test fail_settings_burn_redeemer_cannot_mint() fail {
  cl_mint(Burn, cl_tx([], [], from_asset(policy, token_name, 1)))
}

use aiken/collection/list
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId, has_nft_strict}
use cardano/certificate.{StakePoolId}
use cardano/transaction.{InlineDatum, Transaction}
use contracts_library/settings/types.{SettingsDatum}

/// Protocol configuration read by Vigil account validators.
pub type Config {
  operator: Credential,
  paused: Bool,
  groups: Pairs<ByteArray, List<StakePoolId>>,
}

/// Single-field wrapper required by contracts-library's `settings_typed`
/// validator, which only accepts values shaped `Constr(0, [_])`.
pub type VigilSettings {
  config: Config,
}

/// Read Vigil's configuration from the Settings reference input holding the
/// NFT `(settings_policy, settings_token_name)` at `Script(settings_policy)`.
/// Both identifiers must come from validator parameters. Requiring the script
/// address removes Vigil's reliance on ContractsLibrary keeping the NFT locked
/// there. Fails if the reference input is missing, at another address, or
/// malformed.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> Config {
  let settings_input =
    list.expect_find(
      tx.reference_inputs,
      fn(input) {
        and {
          input.output.address.payment_credential == Script(settings_policy),
          has_nft_strict(
            input.output.value,
            settings_policy,
            settings_token_name,
          ),
        }
      },
    )
  expect InlineDatum(datum) = settings_input.output.datum
  expect settings_datum: SettingsDatum = datum
  expect wrapped: VigilSettings = settings_datum.current
  wrapped.config
}

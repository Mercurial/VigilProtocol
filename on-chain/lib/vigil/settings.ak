use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{StakePoolId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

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
/// NFT `(settings_policy, settings_token_name)`. Both identifiers must come
/// from validator parameters. Fails if the reference input is missing or
/// malformed.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> Config {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect wrapped: VigilSettings = datum.current
  wrapped.config
}

import {
  type BlockInfo,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  deserializePoolId,
  hexToString,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  stringToHex,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  type Credential,
  credentialToData,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

// Vigil's Settings instance, driven through @contracts-library/meshjs (beta).
// Stores `VigilSettings { config: Config { operator, paused, groups } }` in the
// contracts-library `settings_typed` UTxO. No Node-only imports.

/**
 * How long a propose transaction stays valid. Must outlast block production
 * plus submission; apply waits for this window (plus applyDelay) to close.
 */
export const PROPOSE_TTL_MS = 60_000;

/**
 * Lovelace locked in the Settings UTxO at launch. Sized above the 1.5 ADA
 * library default so `propose` (which stores both current and next configs in
 * one inline datum) stays above the ledger min-UTxO requirement.
 */
export const DEFAULT_SETTINGS_LOVELACE = 5_000_000n;

/** Chain provider that can both read state and submit transactions. */
export type VigilProvider = IFetcher & ISubmitter;

/** Identifying NFT and script address of a launched Settings instance. */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/** Everything needed to re-derive a Settings instance (persist in settings.json). */
export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
};

/** Vigil protocol configuration stored inside `VigilSettings { config }`. */
export type VigilConfig = {
  operator: Credential;
  paused: boolean;
  /** Group id (UTF-8 string) -> stake pool key hashes (56 hex chars or bech32 pool1...). */
  groups: Record<string, string[]>;
};

/** The current Vigil config and any pending proposal. */
export type SettingsState = {
  config: VigilConfig;
  pending: { config: VigilConfig; applyAfter: number } | null;
};

const HEX_28_BYTES = /^[0-9a-fA-F]{56}$/;

/** Normalize a stake pool id (bech32 `pool1...` or 56-char hex hash) to lowercase hex hash. */
export function toPoolKeyHash(poolId: string): string {
  const trimmed = poolId.trim();
  if (HEX_28_BYTES.test(trimmed)) return trimmed.toLowerCase();
  if (trimmed.startsWith("pool1")) {
    const hash = deserializePoolId(trimmed).toLowerCase();
    if (HEX_28_BYTES.test(hash)) return hash;
  }
  throw new Error(`Invalid stake pool id: "${poolId}"`);
}

function normalizeCredential(cred: Credential): Credential {
  const hash = cred.hash.trim().toLowerCase();
  if (!HEX_28_BYTES.test(hash)) {
    throw new Error(`Invalid credential hash: "${cred.hash}"`);
  }
  return { kind: cred.kind, hash };
}

/** Return a canonical copy of `config` with lowercase hashes and hex pool ids. */
export function normalizeConfig(config: VigilConfig): VigilConfig {
  const groups: Record<string, string[]> = {};
  for (const [groupId, pools] of Object.entries(config.groups)) {
    groups[groupId] = pools.map(toPoolKeyHash);
  }
  return {
    operator: normalizeCredential(config.operator),
    paused: config.paused,
    groups,
  };
}

/** Structural equality on normalized Vigil configs. */
export function configsEqual(a: VigilConfig, b: VigilConfig): boolean {
  const na = normalizeConfig(a);
  const nb = normalizeConfig(b);
  if (
    na.paused !== nb.paused ||
    na.operator.kind !== nb.operator.kind ||
    na.operator.hash !== nb.operator.hash
  ) {
    return false;
  }
  const keysA = Object.keys(na.groups);
  const keysB = Object.keys(nb.groups);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    const pa = na.groups[key];
    const pb = nb.groups[key];
    if (!pa || !pb || pa.length !== pb.length) return false;
    for (let i = 0; i < pa.length; i++) {
      if (pa[i] !== pb[i]) return false;
    }
  }
  return true;
}

/** Read the latest block through the provider interface (falling back to raw `blocks/latest`). */
export async function fetchLatestBlock(fetcher: IFetcher): Promise<BlockInfo> {
  if (typeof fetcher.fetchLatestBlock === "function") {
    return fetcher.fetchLatestBlock();
  }
  const block = (await fetcher.get("blocks/latest")) as {
    epoch?: number;
    slot?: string | number;
    time?: number;
    hash?: string;
    height?: number;
  };
  return {
    confirmations: 0,
    epoch: Number(block.epoch ?? 0),
    epochSlot: "0",
    fees: "0",
    hash: String(block.hash ?? ""),
    height: block.height,
    nextBlock: "",
    operationalCertificate: "",
    output: "0",
    previousBlock: "",
    size: 0,
    slot: String(block.slot ?? "0"),
    slotLeader: "",
    time: Number(block.time ?? 0),
    txCount: 0,
    VRFKey: "",
  };
}

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetchLatestBlock(fetcher);
  return Number(block.time) * 1000;
}

/** The contracts-library parameters of a deployment. */
export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** The parameterised `settings_typed` script (accepts `Constr(0, [_])`). */
export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

/** Enterprise script address of a Settings policy id on `networkId`. */
export function settingsAddressFor(policyId: string, networkId: 0 | 1): string {
  return serializeAddressObj(scriptAddress(policyId), networkId);
}

/** The settings NFT and address derived from a deployment. */
export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/** Locate the Settings UTxO holding the NFT, or undefined if not on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

/**
 * Encode `VigilSettings { config: Config { operator, paused, groups } }` as
 * Plutus Data: `Constr 0 [Constr 0 [operator, paused, Map<group, List<pool>>]]`.
 */
export function vigilSettingsData(config: VigilConfig): Data {
  const norm = normalizeConfig(config);
  const groupsMap = new Map<Data, Data>();
  for (const [groupId, pools] of Object.entries(norm.groups)) {
    groupsMap.set(stringToHex(groupId), pools);
  }
  return mConStr0([
    mConStr0([
      credentialToData(norm.operator),
      norm.paused ? mConStr1([]) : mConStr0([]),
      groupsMap,
    ]),
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
  list?: PlutusJson[];
  map?: Array<{ k: PlutusJson; v: PlutusJson }>;
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function decodeCredential(value: PlutusJson | undefined): Credential {
  const tag = constrIndex(value);
  const hash = value?.fields?.[0]?.bytes;
  if ((tag !== 0 && tag !== 1) || typeof hash !== "string" || !HEX_28_BYTES.test(hash)) {
    throw new Error("Settings value has invalid operator Credential");
  }
  return { kind: tag === 0 ? "key" : "script", hash: hash.toLowerCase() };
}

function decodeBool(value: PlutusJson | undefined): boolean {
  const tag = constrIndex(value);
  if ((tag !== 0 && tag !== 1) || (value?.fields?.length ?? 0) !== 0) {
    throw new Error("Settings value has invalid paused Bool");
  }
  return tag === 1;
}

/** Minimum Settings applyDelay on mainnet: one 5-day epoch in milliseconds. */
export const MAINNET_MIN_APPLY_DELAY_MS = 432_000_000;

function decodeGroups(value: PlutusJson | undefined): Record<string, string[]> {
  if (!Array.isArray(value?.map)) {
    throw new Error("Settings value has invalid groups Pairs");
  }
  const groups: Record<string, string[]> = {};
  for (const entry of value.map) {
    if (typeof entry.k?.bytes !== "string" || !Array.isArray(entry.v?.list)) {
      throw new Error("Settings value has malformed group entry");
    }
    const groupId = hexToString(entry.k.bytes);
    // Reject duplicates: on-chain `pairs.get_first` takes the first entry while
    // plain JS object assignment would overwrite it with the last.
    if (Object.hasOwn(groups, groupId)) {
      throw new Error(`Settings value has duplicate group key "${groupId}"`);
    }
    const pools: string[] = [];
    for (const item of entry.v.list) {
      if (typeof item?.bytes !== "string" || !HEX_28_BYTES.test(item.bytes)) {
        throw new Error("Settings value has invalid stake pool id");
      }
      pools.push(item.bytes.toLowerCase());
    }
    groups[groupId] = pools;
  }
  return groups;
}

function decodeVigilSettings(value: PlutusJson | undefined): VigilConfig {
  if (constrIndex(value) !== 0 || value?.fields?.length !== 1) {
    throw new Error("Settings value is not a VigilSettings record");
  }
  const inner = value.fields[0];
  if (constrIndex(inner) !== 0 || inner?.fields?.length !== 3) {
    throw new Error("Settings value is not a VigilSettings Config record");
  }
  return {
    operator: decodeCredential(inner.fields[0]),
    paused: decodeBool(inner.fields[1]),
    groups: decodeGroups(inner.fields[2]),
  };
}

/** Plutus `Option`: `Constr 0 [x]` is Some(x), `Constr 1 []` is None. */
function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

/** Decode the Settings UTxO's inline datum into Vigil config state + library datum. */
export function decodeSettings(datumCbor: string): {
  state: SettingsState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const config = decodeVigilSettings(current);
  const nextValue = decodeOption(next);
  const nextApplyValue = decodeOption(nextApply);
  const pending =
    nextValue && nextApplyValue?.int !== undefined
      ? { config: decodeVigilSettings(nextValue), applyAfter: Number(nextApplyValue.int) }
      : null;
  return {
    state: { config, pending },
    datum: {
      current: vigilSettingsData(config),
      next: pending ? vigilSettingsData(pending.config) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
  return pubKeyHash;
}

export type SettingsInput = {
  /** Reads chain state and submits. Share the same provider instance with the wallet. */
  provider: VigilProvider;
  /** Admin wallet that pays, signs, and owns the Settings instance. */
  wallet: TxWallet;
  /** "preview", "preprod", "mainnet", or a devnet `customNetwork(...)`. */
  network: NetworkInput;
};

/**
 * Launch a new Vigil Settings instance owned by the wallet's payment key.
 * Defaults to operator = admin key, paused = false, groups = {}.
 */
export async function launchSettings(
  input: SettingsInput & {
    config?: Partial<VigilConfig>;
    /** Minimum delay in ms between proposing and applying Settings updates. */
    applyDelay: number;
    minUtxoLovelace?: bigint;
  },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  if (!Number.isSafeInteger(input.applyDelay) || input.applyDelay < 0) {
    throw new Error(
      `Invalid applyDelay: expected non-negative integer ms, got ${input.applyDelay}`,
    );
  }
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay,
  };
  const initialConfig: VigilConfig = normalizeConfig({
    operator: input.config?.operator ?? { kind: "key", hash: authKeyHash },
    paused: input.config?.paused ?? false,
    groups: input.config?.groups ?? {},
  });

  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: vigilSettingsData(initialConfig),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
    minUtxoLovelace: input.minUtxoLovelace ?? DEFAULT_SETTINGS_LOVELACE,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment };
}

/** A launched Vigil Settings instance: read config, propose updates, apply them. */
export class ProtocolSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.ref = settingsRefFor(input.deployment, networkConfig(input.network).networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /** Fetch the Settings UTxO and its decoded state + datum. */
  async fetch(): Promise<{ utxo: UTxO; state: SettingsState; datum: SettingsDatum }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.ref.address}. ` +
          "Launch it first (`just settings-init --delay <ms>`).",
      );
    }
    return { utxo, ...decodeSettings(utxo.output.plutusData!) };
  }

  /** Read the current Vigil config and any pending proposal. */
  async read(): Promise<SettingsState> {
    return (await this.fetch()).state;
  }

  /**
   * Propose a new Vigil config. Returns the unsigned tx and the earliest POSIX
   * ms timestamp at which `apply` will be accepted.
   */
  async propose(
    config: VigilConfig,
    options?: { now?: number; ttlMs?: number },
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    const validFrom = options?.now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: options?.ttlMs ?? PROPOSE_TTL_MS,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: vigilSettingsData(config),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /** Apply the pending proposal once `now` reaches `applyAfter`. */
  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}

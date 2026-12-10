import {
  applyParamsToScript,
  type BuiltTx,
  certificate,
  deserializeAddress,
  guard,
  type IFetcher,
  KoiosProvider,
  mConStr0,
  metadata,
  minCoin,
  networkConfig,
  type NetworkInput,
  output,
  pubKeyAddress,
  referenceInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  serializePoolId,
  serializeRewardAddress,
  spend,
  stringToHex,
  TxBuilder,
  type TxPart,
  type TxWallet,
  type UTxO,
  withdrawal,
} from "@meshsdk/core";
import { addressToData, credentialToData } from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  encodeOpenMetadata,
  encodeRebalanceMetadata,
  VIGIL_METADATA_LABEL,
} from "./metadata.js";
import type { MoveReason } from "./optimizer.js";
import {
  findSettingsUtxo,
  settingsAddressFor,
  type SettingsRef,
  toPoolKeyHash,
  type VigilProvider,
} from "./settings.js";

// Framework-agnostic bindings for the Vigil `account` staking validator.
// No Node-only imports; safe for both backend and browser bundles.

export const LANGUAGE_VERSION = "V3" as const;

/** Maximum protocol reward fee rate in basis points (10%), matching `account.ak`. */
export const MAX_FEE_BPS = 1_000;

/** Default protocol reward fee rate in basis points (5%). */
export const DEFAULT_FEE_BPS = 500;

/** Default minimum controlled stake for the operator to serve an account (100 ADA). */
export const DEFAULT_MIN_STAKE_LOVELACE = 100_000_000n;

const BPS_DENOMINATOR = 10_000n;
const HEX_28_BYTES = /^[0-9a-fA-F]{56}$/;
const UNIT_REDEEMER = { data: mConStr0([]) };

/** Minimal CIP-57 blueprint shape read by this library. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The blueprint inlined at build time, or null if on-chain has not been built. */
export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** Find a validator's compiled CBOR by `<validator>.<purpose>` suffix. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** Pull the compiled `account` validator out of a blueprint. */
export function getAccountValidator(blueprint: Blueprint): string {
  return findValidator(blueprint, "account.publish");
}

/** Return the bundled `account` validator CBOR, or throw if none was bundled. */
export function getBundledAccountValidator(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getAccountValidator(bundledBlueprint);
}

/**
 * Reward withdrawal fee in lovelace, matching `calculate_fee` in `account.ak`:
 * `fee_bps` clamped to `[0, 1_000]`, rounded up (`ceil(amount * rate / 10_000)`).
 */
export function calculateFee(amount: bigint, feeBps: number): bigint {
  if (amount <= 0n) return 0n;
  const rate = BigInt(Math.max(0, Math.min(MAX_FEE_BPS, Math.trunc(feeBps))));
  if (rate === 0n) return 0n;
  return (amount * rate + BPS_DENOMINATOR - 1n) / BPS_DENOMINATOR;
}

/**
 * Exact lovelace to send to the treasury for a withdrawal: 0 when no fee is
 * owed, otherwise `max(fee, minUtxoLovelace)` so the output satisfies the
 * ledger minimum UTxO rule.
 */
export function feeOutputLovelace(
  amount: bigint,
  feeBps: number,
  minUtxoLovelace: bigint,
): bigint {
  const fee = calculateFee(amount, feeBps);
  if (fee === 0n) return 0n;
  return fee > minUtxoLovelace ? fee : minUtxoLovelace;
}

/** Parameters identifying a single Vigil account (matching `account.ak`). */
export type AccountParams = {
  /** Owner credential hash (56 hex chars; payment key hash unless `ownerKind` is `"script"`). */
  ownerKeyHash: string;
  /** Owner credential kind (default `"key"`). */
  ownerKind?: "key" | "script";
  /** Settings NFT policy id (56 hex chars). */
  settingsPolicy: string;
  /** Settings NFT token name in hex (e.g. `SETTINGS_TOKEN_NAME`). */
  settingsTokenName: string;
  /** Curated pool group id (UTF-8 string, e.g. "core"). */
  group: string;
  /** Reward fee in basis points (clamped on-chain to 0..1000). */
  feeBps: number;
  /** Exact bech32 treasury address receiving withdrawal fees. */
  treasury: string;
};

/** Purely derived script and addresses for an account. */
export type DerivedAccount = {
  scriptCode: string;
  script: { code: string; version: typeof LANGUAGE_VERSION };
  scriptHash: string;
  rewardAddress: string;
  baseAddress: string;
};

/** Live on-chain staking status of a Vigil account. */
export type AccountStatus = {
  active: boolean;
  poolId: string | null;
  controlledStake: bigint;
  withdrawableRewards: bigint;
};

function assertHash28(value: string, label: string): string {
  const norm = value.trim().toLowerCase();
  if (!HEX_28_BYTES.test(norm)) {
    throw new Error(`Invalid ${label}: expected 56 hex chars, got "${value}"`);
  }
  return norm;
}

/**
 * Derive the parameterised `account` script, its hash, its reward address, and
 * the owner's base address (owner payment key + script stake credential).
 * Pure: requires no wallet or network access.
 */
export function deriveAccount(
  params: AccountParams,
  networkId: 0 | 1 = 0,
  compiledCode?: string,
): DerivedAccount {
  const ownerKeyHash = assertHash28(params.ownerKeyHash, "ownerKeyHash");
  const ownerKind = params.ownerKind ?? "key";
  const settingsPolicy = assertHash28(params.settingsPolicy, "settingsPolicy");
  if (!Number.isSafeInteger(params.feeBps)) {
    throw new Error(`Invalid feeBps: expected safe integer, got ${params.feeBps}`);
  }

  const baseCode = compiledCode ?? getBundledAccountValidator();
  const scriptCode = applyParamsToScript(
    baseCode,
    [
      credentialToData({ kind: ownerKind, hash: ownerKeyHash }),
      settingsPolicy,
      params.settingsTokenName.toLowerCase(),
      stringToHex(params.group),
      params.feeBps,
      addressToData(params.treasury),
    ],
    "Mesh",
  );
  const scriptHash = resolveScriptHash(scriptCode, LANGUAGE_VERSION);
  const baseAddrObj =
    ownerKind === "script"
      ? scriptAddress(ownerKeyHash, scriptHash, true)
      : pubKeyAddress(ownerKeyHash, scriptHash, true);
  return {
    scriptCode,
    script: { code: scriptCode, version: LANGUAGE_VERSION },
    scriptHash,
    rewardAddress: serializeRewardAddress(scriptHash, true, networkId),
    baseAddress: serializeAddressObj(baseAddrObj, networkId),
  };
}

export type AccountInput = {
  params: AccountParams;
  provider: VigilProvider;
  network: NetworkInput;
  /** Default wallet for building transactions; individual methods may override it. */
  wallet?: TxWallet;
  /** Optional override for the compiled `account` validator CBOR hex. */
  compiledCode?: string;
};

function hasHttp404(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const obj = value as {
    status?: unknown;
    status_code?: unknown;
    data?: { status?: unknown; status_code?: unknown };
    response?: { status?: unknown };
  };
  return (
    obj.status === 404 ||
    obj.status_code === 404 ||
    obj.data?.status === 404 ||
    obj.data?.status_code === 404 ||
    obj.response?.status === 404
  );
}

/**
 * Match structured HTTP 404 responses from Mesh's Blockfrost/Yaci providers
 * (`parseHttpError` serialises `{ data, headers, status: 404 }` as JSON).
 * Unrelated errors are never swallowed even if their text mentions "404".
 */
function isNotFoundError(err: unknown): boolean {
  if (typeof err === "string") {
    try {
      return hasHttp404(JSON.parse(err));
    } catch {
      return false;
    }
  }
  return hasHttp404(err);
}

function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

const INACTIVE_ACCOUNT_STATUS: AccountStatus = {
  active: false,
  poolId: null,
  controlledStake: 0n,
  withdrawableRewards: 0n,
};

/**
 * Read current delegation, controlled stake, and withdrawable rewards for any
 * bech32 stake address across Blockfrost, Koios, and Yaci providers.
 */
export async function fetchAccountStatus(
  provider: IFetcher,
  rewardAddress: string,
): Promise<AccountStatus> {
  // Blockfrost-shaped providers are read raw: MeshJS's `fetchAccountInfo` computes
  // `active || active_epoch !== null`, which reports a deregistered account as active
  // (Blockfrost keeps `active_epoch` set after deregistration; Yaci omits the field).
  const useRaw = !(provider instanceof KoiosProvider);

  try {
    if (useRaw) {
      const data = (await provider.get(`accounts/${rewardAddress}`)) as {
        active?: boolean;
        pool_id?: string | null;
        controlled_amount?: string | number | null;
        withdrawable_amount?: string | number | null;
      };
      const poolId = data.pool_id ? serializePoolId(toPoolKeyHash(data.pool_id)) : null;
      return {
        active: typeof data.active === "boolean" ? data.active : poolId !== null,
        poolId,
        controlledStake: BigInt(data.controlled_amount ?? 0),
        withdrawableRewards: BigInt(data.withdrawable_amount ?? 0),
      };
    }

    const info = await provider.fetchAccountInfo(rewardAddress);
    const poolId = info.poolId ? serializePoolId(toPoolKeyHash(info.poolId)) : null;
    return {
      active: Boolean(info.active),
      poolId,
      controlledStake: BigInt(info.balance ?? 0),
      withdrawableRewards: BigInt(info.rewards ?? 0),
    };
  } catch (err) {
    // MeshJS 2.0.1's KoiosProvider.fetchAccountInfo dereferences `data[0]` without
    // checking length when Koios returns `200 []` for an unseen stake address, and
    // parseHttpError serializes the resulting TypeError to "{}".
    if (isNotFoundError(err) || (provider instanceof KoiosProvider && err === "{}")) {
      return { ...INACTIVE_ACCOUNT_STATUS };
    }
    throw err;
  }
}

/** High-level API for a single Vigil non-custodial staking account. */
export class Account {
  readonly params: AccountParams;
  readonly networkId: 0 | 1;
  readonly derived: DerivedAccount;
  readonly script: { code: string; version: typeof LANGUAGE_VERSION };
  readonly scriptHash: string;
  readonly rewardAddress: string;
  readonly baseAddress: string;
  readonly settingsRef: SettingsRef;

  private readonly provider: VigilProvider;
  private readonly defaultWallet?: TxWallet;
  private readonly builder: TxBuilder;

  constructor(input: AccountInput) {
    this.params = input.params;
    this.provider = input.provider;
    this.defaultWallet = input.wallet;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.derived = deriveAccount(input.params, this.networkId, input.compiledCode);
    this.script = this.derived.script;
    this.scriptHash = this.derived.scriptHash;
    this.rewardAddress = this.derived.rewardAddress;
    this.baseAddress = this.derived.baseAddress;
    this.settingsRef = {
      policyId: assertHash28(input.params.settingsPolicy, "settingsPolicy"),
      tokenName: input.params.settingsTokenName.toLowerCase(),
      address: settingsAddressFor(input.params.settingsPolicy, this.networkId),
    };
  }

  private resolveWallet(wallet?: TxWallet): TxWallet {
    const w = wallet ?? this.defaultWallet;
    if (!w) throw new Error("No wallet provided to build this transaction");
    return w;
  }

  private async payerKeyHash(payer: TxWallet): Promise<string> {
    const { changeAddress } = await this.builder.readPayer(payer);
    const { pubKeyHash } = deserializeAddress(changeAddress);
    if (!pubKeyHash) throw new Error("Payer change address has no payment key hash");
    return pubKeyHash;
  }

  private witness() {
    return { plutus: this.script, redeemer: UNIT_REDEEMER };
  }

  private async buildFeeOutput(amount: bigint): Promise<TxPart | null> {
    const fee = calculateFee(amount, this.params.feeBps);
    if (fee === 0n) return null;
    const datum = {
      type: "inline" as const,
      data: credentialToData({ kind: "script", hash: this.scriptHash }),
    };
    const draft = output({
      address: this.params.treasury,
      value: { lovelace: fee },
      datum,
      label: "treasuryFee",
    });
    const { params } = await this.builder.chain();
    const lovelace = feeOutputLovelace(amount, this.params.feeBps, minCoin(draft, params));
    return lovelace === fee
      ? draft
      : output({
          address: this.params.treasury,
          value: { lovelace },
          datum,
          label: "treasuryFee",
        });
  }

  /**
   * Open the account in one owner-signed transaction: register the stake
   * credential, delegate stake to `poolId`, delegate vote to always-abstain,
   * and announce the account parameters under metadata label `84445`.
   */
  async open(poolId: string, wallet?: TxWallet): Promise<BuiltTx> {
    const payer = this.resolveWallet(wallet);
    const payerPkh = await this.payerKeyHash(payer);
    const pool = toPoolKeyHash(poolId);
    const openMeta = encodeOpenMetadata({
      owner: {
        kind: this.params.ownerKind ?? "key",
        hash: this.params.ownerKeyHash,
      },
      group: this.params.group,
      treasury: this.params.treasury,
      feeBps: this.params.feeBps,
    });
    return this.builder.build(
      [
        certificate.stakeRegistration({ stake: this.rewardAddress, witness: this.witness() }),
        certificate.stakeDelegation({ stake: this.rewardAddress, pool, witness: this.witness() }),
        certificate.voteDelegation({
          stake: this.rewardAddress,
          drep: "alwaysAbstain",
          witness: this.witness(),
        }),
        metadata({ metadataLabel: VIGIL_METADATA_LABEL, value: openMeta }),
        guard.pubKey({ keyHash: payerPkh }),
      ],
      { payer },
    );
  }

  /** Send `lovelace` from the owner's wallet to the account's base address. */
  async deposit(lovelace: bigint, wallet?: TxWallet): Promise<BuiltTx> {
    if (lovelace <= 0n) throw new Error("Deposit amount must be positive");
    const payer = this.resolveWallet(wallet);
    return this.builder.build(
      [output({ address: this.baseAddress, value: { lovelace }, label: "deposit" })],
      { payer },
    );
  }

  /**
   * Send ADA from the account's base address back to the owner's wallet.
   * Spending base-address UTxOs checks only the owner's payment key (the
   * staking script does not run). Omit `lovelace` to reclaim everything.
   */
  async reclaim(lovelace?: bigint, wallet?: TxWallet): Promise<BuiltTx> {
    if (lovelace !== undefined && lovelace <= 0n) {
      throw new Error("Reclaim amount must be positive");
    }
    const baseUtxos = await this.provider.fetchAddressUTxOs(this.baseAddress);
    if (baseUtxos.length === 0) {
      throw new Error(`No UTxOs found at account base address ${this.baseAddress}`);
    }

    const payer = this.resolveWallet(wallet);
    const { changeAddress } = await this.builder.readPayer(payer);

    if (lovelace === undefined) {
      return this.builder.build(
        baseUtxos.map((utxo) => spend.pubKey({ utxo })),
        { payer },
      );
    }

    const totalBase = baseUtxos.reduce((sum, u) => sum + lovelaceOf(u), 0n);
    if (lovelace > totalBase) {
      throw new Error(
        `Requested ${lovelace} lovelace, but account base address only holds ${totalBase} lovelace`,
      );
    }

    const { params } = await this.builder.chain();
    const reclaimOut = output({ address: changeAddress, value: { lovelace }, label: "reclaim" });
    const minReclaim = minCoin(reclaimOut, params);
    if (lovelace < minReclaim) {
      throw new Error(
        `Reclaim amount ${lovelace} lovelace is below the ledger minimum output (${minReclaim} lovelace).`,
      );
    }

    const sorted = [...baseUtxos].sort((a, b) => (lovelaceOf(b) > lovelaceOf(a) ? 1 : -1));
    const selected: UTxO[] = [];
    let selectedLovelace = 0n;
    const remainderAssets: Record<string, bigint> = {};

    const minForRemainder = () => {
      const hasTokens = Object.keys(remainderAssets).length > 0;
      return minCoin(
        output({
          address: this.baseAddress,
          value: hasTokens ? { ...remainderAssets, lovelace: 1n } : { lovelace: 1n },
        }),
        params,
      );
    };

    for (const utxo of sorted) {
      selected.push(utxo);
      selectedLovelace += lovelaceOf(utxo);
      for (const a of utxo.output.amount) {
        if (a.unit !== "lovelace") {
          remainderAssets[a.unit] = (remainderAssets[a.unit] ?? 0n) + BigInt(a.quantity);
        }
      }
      if (selectedLovelace >= lovelace) {
        const rem = selectedLovelace - lovelace;
        const hasTokens = Object.keys(remainderAssets).length > 0;
        if ((!hasTokens && rem === 0n) || rem >= minForRemainder()) break;
      }
    }

    const remainder = selectedLovelace - lovelace;
    const hasTokens = Object.keys(remainderAssets).length > 0;
    const parts: TxPart[] = [
      ...selected.map((utxo) => spend.pubKey({ utxo })),
      reclaimOut,
    ];

    if (remainder > 0n || hasTokens) {
      const minRem = minForRemainder();
      if (remainder < minRem) {
        throw new Error(
          `Remaining ${remainder} lovelace at account base address is below the ledger minimum ` +
            `(${minRem} lovelace); reclaim all funds instead.`,
        );
      }
      parts.push(
        output({
          address: this.baseAddress,
          value: { ...remainderAssets, lovelace: remainder },
          label: "accountRemainder",
        }),
      );
    }

    return this.builder.build(parts, { payer });
  }

  /**
   * Operator transaction: re-delegate the account to `poolId` with the live
   * Settings UTxO as a reference input, signed only by the operator. When
   * `activity` is provided, attaches a metadata record under label `84445`.
   */
  async rebalance(
    poolId: string,
    operatorWallet?: TxWallet,
    activity?: { fromPool: string | null; reason: MoveReason; epoch?: number },
  ): Promise<BuiltTx> {
    const payer = this.resolveWallet(operatorWallet);
    const payerPkh = await this.payerKeyHash(payer);
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settingsRef);
    if (settingsUtxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.settingsRef.address}. ` +
          "Launch it first (`just settings-init --delay <ms>`).",
      );
    }
    const pool = toPoolKeyHash(poolId);
    const parts: TxPart[] = [
      certificate.stakeDelegation({ stake: this.rewardAddress, pool, witness: this.witness() }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      guard.pubKey({ keyHash: payerPkh }),
    ];
    if (activity !== undefined) {
      parts.push(
        metadata({
          metadataLabel: VIGIL_METADATA_LABEL,
          value: encodeRebalanceMetadata({
            accountHash: this.scriptHash,
            fromPool: activity.fromPool,
            toPool: serializePoolId(pool),
            reason: activity.reason,
            epoch: activity.epoch,
          }),
        }),
      );
    }
    return this.builder.build(parts, { payer });
  }

  /**
   * Owner transaction: withdraw all staking rewards and pay the tagged
   * treasury fee output when `fee > 0`. Zero balance needs no fee output.
   */
  async withdraw(wallet?: TxWallet): Promise<BuiltTx> {
    const payer = this.resolveWallet(wallet);
    const payerPkh = await this.payerKeyHash(payer);
    const { withdrawableRewards } = await this.status();

    const parts: TxPart[] = [
      withdrawal.plutus({
        script: this.script,
        redeemer: UNIT_REDEEMER,
        rewardAddress: this.rewardAddress,
        amount: withdrawableRewards,
      }),
      guard.pubKey({ keyHash: payerPkh }),
    ];
    const feeOut = await this.buildFeeOutput(withdrawableRewards);
    if (feeOut !== null) parts.push(feeOut);
    return this.builder.build(parts, { payer });
  }

  /**
   * Owner transaction: withdraw any remaining rewards (paying the fee output
   * if required) and deregister the stake credential, refunding the deposit.
   */
  async close(wallet?: TxWallet): Promise<BuiltTx> {
    const payer = this.resolveWallet(wallet);
    const payerPkh = await this.payerKeyHash(payer);
    const { withdrawableRewards } = await this.status();

    const parts: TxPart[] = [];
    if (withdrawableRewards > 0n) {
      parts.push(
        withdrawal.plutus({
          script: this.script,
          redeemer: UNIT_REDEEMER,
          rewardAddress: this.rewardAddress,
          amount: withdrawableRewards,
        }),
      );
      const feeOut = await this.buildFeeOutput(withdrawableRewards);
      if (feeOut !== null) parts.push(feeOut);
    }
    parts.push(
      certificate.stakeDeregistration({ stake: this.rewardAddress, witness: this.witness() }),
      guard.pubKey({ keyHash: payerPkh }),
    );
    return this.builder.build(parts, { payer });
  }

  /** Read current delegation, controlled stake, and withdrawable rewards. */
  async status(): Promise<AccountStatus> {
    return fetchAccountStatus(this.provider, this.rewardAddress);
  }
}

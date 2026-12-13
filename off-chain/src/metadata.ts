import {
  deserializeAddress,
  type MetadataValueInput,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializePoolId,
} from "@meshsdk/core";
import type { Credential } from "@contracts-library/meshjs";

import type { MoveReason } from "./optimizer.js";
import { toPoolKeyHash } from "./settings.js";

// Transaction metadata schema under label 84445 for Vigil account announcements
// (`open`) and operator re-delegation activity records (`rebalance`).
// Every metadata string and byte string stays within Cardano's 64-byte limit.
// Browser- and Node-safe (no Node imports).

export const VIGIL_METADATA_LABEL = 84445;
export const VIGIL_METADATA_VERSION = 1;
export const MAX_METADATA_BYTES = 64;

const HEX_28_BYTES = /^[0-9a-fA-F]{56}$/;
const HEX_0X_BYTES = /^0x([0-9a-fA-F]{2})+$/;
const BPS_SCALE = 10_000;
const UTF8_ENCODER = new TextEncoder();

export type OpenAnnouncement = {
  version: 1;
  type: "open";
  owner: Credential;
  group: string;
  treasury: string;
  feeBps: number;
};

export type RebalanceMetadata = {
  version: 1;
  type: "rebalance";
  /** 28-byte account script hash (56 lowercase hex chars). */
  accountHash: string;
  /** Pool left (bech32 `pool1...`), or `null` if not previously delegated. */
  fromPool: string | null;
  /** Pool delegated to (bech32 `pool1...`). */
  toPool: string;
  /** Structured decision reason from `decideRebalance`. */
  reason: MoveReason;
  /** Chain epoch when the operator built the move (used for cooldown). */
  epoch?: number;
};

export type VigilMetadata = OpenAnnouncement | RebalanceMetadata;

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function assertUtf8WithinLimit(value: string, label: string): string {
  const len = UTF8_ENCODER.encode(value).length;
  if (len === 0 || len > MAX_METADATA_BYTES) {
    throw new Error(`Invalid ${label}: must be 1..${MAX_METADATA_BYTES} UTF-8 bytes, got ${len}`);
  }
  return value;
}

export function assertHash28(value: string, label: string): string {
  const norm = value.trim().toLowerCase();
  if (!HEX_28_BYTES.test(norm)) {
    throw new Error(`Invalid ${label}: expected 56 hex chars, got "${value}"`);
  }
  return norm;
}

/** Encode a Shelley bech32 address (base or enterprise) into raw CIP-19 bytes (29 or 57 bytes). */
export function addressToBytes(bech32: string): Uint8Array {
  const trimmed = bech32.trim();
  const networkId = trimmed.startsWith("addr1")
    ? 1
    : trimmed.startsWith("addr_test1")
      ? 0
      : -1;
  if (networkId < 0) {
    throw new Error(`Invalid Shelley address prefix: "${bech32}"`);
  }
  const parts = deserializeAddress(trimmed);
  const hasPayKey = parts.pubKeyHash.length === 56;
  const hasPayScript = parts.scriptHash.length === 56;
  const hasStakeKey = parts.stakeCredentialHash.length === 56;
  const hasStakeScript = parts.stakeScriptCredentialHash.length === 56;

  if (hasPayKey === hasPayScript) {
    throw new Error(`Address has invalid payment credential: "${bech32}"`);
  }
  if (hasStakeKey && hasStakeScript) {
    throw new Error(`Address has invalid stake credential: "${bech32}"`);
  }

  const payHex = hasPayKey ? parts.pubKeyHash : parts.scriptHash;
  const hasStake = hasStakeKey || hasStakeScript;
  const typeNibble = hasStake
    ? (hasPayScript ? 1 : 0) | (hasStakeScript ? 2 : 0)
    : hasPayScript
      ? 7
      : 6;
  const header = ((typeNibble << 4) | networkId).toString(16).padStart(2, "0");
  const stakeHex = hasStakeKey
    ? parts.stakeCredentialHash
    : hasStakeScript
      ? parts.stakeScriptCredentialHash
      : "";
  return hexToBytes(header + payHex + stakeHex);
}

/** Decode raw CIP-19 Shelley address bytes (29 or 57 bytes) back to a bech32 address. */
export function bytesToAddress(bytes: Uint8Array): string {
  if (bytes.length !== 29 && bytes.length !== 57) {
    throw new Error(`Invalid Shelley address byte length: expected 29 or 57, got ${bytes.length}`);
  }
  const header = bytes[0]!;
  const typeNibble = header >> 4;
  const networkId = header & 0x0f;
  if (networkId !== 0 && networkId !== 1) {
    throw new Error(`Invalid Shelley address network id: ${networkId}`);
  }

  const hex = bytesToHex(bytes);
  const payHex = hex.slice(2, 58);

  if (typeNibble === 6 || typeNibble === 7) {
    if (bytes.length !== 29) {
      throw new Error(`Enterprise address must be 29 bytes, got ${bytes.length}`);
    }
    const addrObj = typeNibble === 7 ? scriptAddress(payHex) : pubKeyAddress(payHex);
    return serializeAddressObj(addrObj, networkId);
  }
  if (typeNibble >= 0 && typeNibble <= 3) {
    if (bytes.length !== 57) {
      throw new Error(`Base address must be 57 bytes, got ${bytes.length}`);
    }
    const stakeHex = hex.slice(58, 114);
    const payIsScript = (typeNibble & 1) !== 0;
    const stakeIsScript = (typeNibble & 2) !== 0;
    const addrObj = payIsScript
      ? scriptAddress(payHex, stakeHex, stakeIsScript)
      : pubKeyAddress(payHex, stakeHex, stakeIsScript);
    return serializeAddressObj(addrObj, networkId);
  }
  throw new Error(`Unsupported Shelley address type nibble: ${typeNibble}`);
}

/** Encode an `open` announcement for metadata label `84445`. */
export function encodeOpenMetadata(input: {
  owner: Credential;
  group: string;
  treasury: string;
  feeBps: number;
}): MetadataValueInput {
  const ownerKind: string = input.owner.kind;
  if (ownerKind !== "key" && ownerKind !== "script") {
    throw new Error(`Invalid owner credential kind: "${ownerKind}"`);
  }
  const ownerHash = assertHash28(input.owner.hash, "owner.hash");
  const group = assertUtf8WithinLimit(input.group, "group");
  const treasuryBytes = addressToBytes(input.treasury);
  if (!Number.isSafeInteger(input.feeBps) || input.feeBps < 0) {
    throw new Error(`Invalid feeBps: expected non-negative safe integer, got ${input.feeBps}`);
  }

  return {
    v: VIGIL_METADATA_VERSION,
    type: "open",
    owner_kind: input.owner.kind,
    owner_hash: hexToBytes(ownerHash),
    group,
    treasury: treasuryBytes,
    fee_bps: input.feeBps,
  };
}

function encodeMoveReason(reason: MoveReason): Record<string, MetadataValueInput> {
  switch (reason.code) {
    case "not_delegated":
      return { code: "not_delegated" };
    case "outside_group":
      return {
        code: "outside_group",
        current_pool: assertUtf8WithinLimit(reason.currentPoolId, "currentPoolId"),
      };
    case "retired":
      return reason.retiringEpoch !== null
        ? { code: "retired", retiring_epoch: reason.retiringEpoch }
        : { code: "retired" };
    case "retiring":
      return { code: "retiring", retiring_epoch: reason.retiringEpoch };
    case "invalid_metrics":
      return { code: "invalid_metrics" };
    case "saturated":
      return {
        code: "saturated",
        saturation_bps: Math.round(reason.saturation * BPS_SCALE),
        max_saturation_bps: Math.round(reason.maxSaturation * BPS_SCALE),
      };
    case "pledge_not_met":
      if (reason.pledge < 0n) throw new Error(`Invalid pledge: ${reason.pledge}`);
      return { code: "pledge_not_met", pledge: reason.pledge };
    case "no_blocks":
      return {
        code: "no_blocks",
        epochs_without_blocks: reason.epochsWithoutBlocks,
        live_epochs: reason.liveEpochs,
      };
    case "better_return":
      return {
        code: "better_return",
        current_return_bps: Math.round(reason.currentReturn * BPS_SCALE),
        best_return_bps: Math.round(reason.bestReturn * BPS_SCALE),
      };
  }
}

/** Encode an operator `rebalance` record for metadata label `84445`. */
export function encodeRebalanceMetadata(input: {
  accountHash: string;
  fromPool: string | null;
  toPool: string;
  reason: MoveReason;
  epoch?: number;
}): MetadataValueInput {
  const accountHash = assertHash28(input.accountHash, "accountHash");
  const toPool = serializePoolId(toPoolKeyHash(input.toPool));
  const fromPool =
    input.fromPool !== null ? serializePoolId(toPoolKeyHash(input.fromPool)) : null;

  const map: Record<string, MetadataValueInput> = {
    v: VIGIL_METADATA_VERSION,
    type: "rebalance",
    account: hexToBytes(accountHash),
    to: assertUtf8WithinLimit(toPool, "toPool"),
    reason: encodeMoveReason(input.reason),
  };
  if (fromPool !== null) {
    map.from = assertUtf8WithinLimit(fromPool, "fromPool");
  }
  if (input.epoch !== undefined) {
    if (!Number.isSafeInteger(input.epoch) || input.epoch < 0) {
      throw new Error(`Invalid epoch: expected non-negative safe integer, got ${input.epoch}`);
    }
    map.epoch = input.epoch;
  }
  return map;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(obj: Record<string, unknown>, known: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) throw new Error(`Unknown metadata field: "${key}"`);
  }
}

function decodeBytes(value: unknown, label: string): Uint8Array {
  let bytes: Uint8Array;
  if (value instanceof Uint8Array) {
    bytes = value;
  } else if (typeof value === "string" && HEX_0X_BYTES.test(value)) {
    bytes = hexToBytes(value.slice(2));
  } else {
    throw new Error(`Invalid ${label}: expected Uint8Array or 0x-prefixed hex string`);
  }
  if (bytes.length > MAX_METADATA_BYTES) {
    throw new Error(`Invalid ${label}: exceeds ${MAX_METADATA_BYTES} bytes`);
  }
  return bytes;
}

function decodeNonNegInt(value: unknown, label: string): number {
  if (typeof value === "bigint") {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`Invalid ${label}: ${value}`);
    return n;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${label}: expected non-negative integer`);
  }
  return value;
}

function decodeNonNegBigInt(value: unknown, label: string): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) throw new Error(`Invalid ${label}: negative`);
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  throw new Error(`Invalid ${label}: expected non-negative integer`);
}

function decodeText(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid ${label}: expected string`);
  }
  return assertUtf8WithinLimit(value, label);
}

function decodeMoveReason(raw: unknown): MoveReason {
  const obj = asRecord(raw, "reason");
  const code = obj.code;
  switch (code) {
    case "not_delegated":
      return { code: "not_delegated" };
    case "outside_group":
      return {
        code: "outside_group",
        currentPoolId: decodeText(obj.current_pool, "reason.current_pool"),
      };
    case "retired":
      return {
        code: "retired",
        retiringEpoch:
          obj.retiring_epoch === undefined || obj.retiring_epoch === null
            ? null
            : decodeNonNegInt(obj.retiring_epoch, "reason.retiring_epoch"),
      };
    case "retiring":
      return {
        code: "retiring",
        retiringEpoch: decodeNonNegInt(obj.retiring_epoch, "reason.retiring_epoch"),
      };
    case "invalid_metrics":
      return { code: "invalid_metrics" };
    case "saturated":
      return {
        code: "saturated",
        saturation: decodeNonNegInt(obj.saturation_bps, "reason.saturation_bps") / BPS_SCALE,
        maxSaturation:
          decodeNonNegInt(obj.max_saturation_bps, "reason.max_saturation_bps") / BPS_SCALE,
      };
    case "pledge_not_met":
      return {
        code: "pledge_not_met",
        pledge: decodeNonNegBigInt(obj.pledge, "reason.pledge"),
      };
    case "no_blocks":
      return {
        code: "no_blocks",
        epochsWithoutBlocks: decodeNonNegInt(
          obj.epochs_without_blocks,
          "reason.epochs_without_blocks",
        ),
        liveEpochs: decodeNonNegInt(obj.live_epochs, "reason.live_epochs"),
      };
    case "better_return":
      return {
        code: "better_return",
        currentReturn:
          decodeNonNegInt(obj.current_return_bps, "reason.current_return_bps") / BPS_SCALE,
        bestReturn: decodeNonNegInt(obj.best_return_bps, "reason.best_return_bps") / BPS_SCALE,
      };
    default:
      throw new Error(`Unknown rebalance reason code: "${String(code)}"`);
  }
}

/** Decode and strictly validate a Vigil metadata payload from label `84445`. */
export function decodeVigilMetadata(raw: unknown): VigilMetadata {
  const obj = asRecord(raw, "metadata");
  const version = decodeNonNegInt(obj.v, "v");
  if (version !== VIGIL_METADATA_VERSION) {
    throw new Error(`Unsupported metadata version: ${version}`);
  }

  if (obj.type === "open") {
    rejectUnknownFields(obj, ["v", "type", "owner_kind", "owner_hash", "group", "treasury", "fee_bps"]);
    const ownerKind = obj.owner_kind;
    if (ownerKind !== "key" && ownerKind !== "script") {
      throw new Error(`Invalid owner_kind: "${String(ownerKind)}"`);
    }
    const ownerBytes = decodeBytes(obj.owner_hash, "owner_hash");
    if (ownerBytes.length !== 28) {
      throw new Error(`Invalid owner_hash length: expected 28 bytes, got ${ownerBytes.length}`);
    }
    const group = decodeText(obj.group, "group");
    const treasuryBytes = decodeBytes(obj.treasury, "treasury");
    const treasury = bytesToAddress(treasuryBytes);
    const feeBps = decodeNonNegInt(obj.fee_bps, "fee_bps");

    return {
      version: 1,
      type: "open",
      owner: { kind: ownerKind, hash: bytesToHex(ownerBytes) },
      group,
      treasury,
      feeBps,
    };
  }

  if (obj.type === "rebalance") {
    rejectUnknownFields(obj, ["v", "type", "account", "from", "to", "reason", "epoch"]);
    const accountBytes = decodeBytes(obj.account, "account");
    if (accountBytes.length !== 28) {
      throw new Error(`Invalid account length: expected 28 bytes, got ${accountBytes.length}`);
    }
    const toRaw = decodeText(obj.to, "to");
    const toPool = serializePoolId(toPoolKeyHash(toRaw));
    let fromPool: string | null = null;
    if (obj.from !== undefined && obj.from !== null) {
      const fromRaw = decodeText(obj.from, "from");
      fromPool = serializePoolId(toPoolKeyHash(fromRaw));
    }
    const reason = decodeMoveReason(obj.reason);
    const epoch =
      obj.epoch === undefined || obj.epoch === null
        ? undefined
        : decodeNonNegInt(obj.epoch, "epoch");

    return {
      version: 1,
      type: "rebalance",
      accountHash: bytesToHex(accountBytes),
      fromPool,
      toPool,
      reason,
      ...(epoch !== undefined ? { epoch } : {}),
    };
  }

  throw new Error(`Unknown metadata type: "${String(obj.type)}"`);
}

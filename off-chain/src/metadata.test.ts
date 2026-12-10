import {
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializePoolId,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  addressToBytes,
  bytesToAddress,
  decodeVigilMetadata,
  encodeOpenMetadata,
  encodeRebalanceMetadata,
  MAX_METADATA_BYTES,
  VIGIL_METADATA_VERSION,
} from "./metadata.js";
import type { MoveReason } from "./optimizer.js";

const OWNER_HASH = "11".repeat(28);
const ACCOUNT_HASH = "77".repeat(28);
const TREASURY_BASE_TESTNET = serializeAddressObj(
  pubKeyAddress("44".repeat(28), "45".repeat(28), false),
  0,
);
const TREASURY_ENT_MAINNET = serializeAddressObj(pubKeyAddress("44".repeat(28)), 1);
const TREASURY_SCRIPT_TESTNET = serializeAddressObj(
  scriptAddress("44".repeat(28), "45".repeat(28), true),
  0,
);
const POOL_A = serializePoolId("aa".repeat(28));
const POOL_B = serializePoolId("bb".repeat(28));

function toIndexerJson(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString("hex")}`;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  if (Array.isArray(value)) return value.map(toIndexerJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = toIndexerJson(v);
    }
    return out;
  }
  return value;
}

function assertAllWithin64Bytes(value: unknown): void {
  if (value instanceof Uint8Array) {
    expect(value.length).toBeLessThanOrEqual(MAX_METADATA_BYTES);
    return;
  }
  if (typeof value === "string") {
    expect(Buffer.byteLength(value, "utf8")).toBeLessThanOrEqual(MAX_METADATA_BYTES);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertAllWithin64Bytes(item);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      expect(Buffer.byteLength(k, "utf8")).toBeLessThanOrEqual(MAX_METADATA_BYTES);
      assertAllWithin64Bytes(v);
    }
  }
}

describe("Shelley address byte encoding", () => {
  it("round-trips base, enterprise, and script addresses across testnet and mainnet within 64 bytes", () => {
    for (const addr of [TREASURY_BASE_TESTNET, TREASURY_ENT_MAINNET, TREASURY_SCRIPT_TESTNET]) {
      const bytes = addressToBytes(addr);
      expect(bytes.length).toBeLessThanOrEqual(MAX_METADATA_BYTES);
      expect(bytesToAddress(bytes)).toBe(addr);
    }
  });

  it("rejects malformed addresses and invalid byte lengths", () => {
    expect(() => addressToBytes("not-an-address")).toThrow();
    expect(() => bytesToAddress(new Uint8Array(10))).toThrow(/expected 29 or 57/);
    const badNet = addressToBytes(TREASURY_ENT_MAINNET);
    badNet[0] = (6 << 4) | 2;
    expect(() => bytesToAddress(badNet)).toThrow(/network id/);
  });
});

describe("Vigil metadata schema (label 84445)", () => {
  it("round-trips open announcements (both direct Uint8Array and indexer 0x-hex JSON)", () => {
    for (const kind of ["key", "script"] as const) {
      const encoded = encodeOpenMetadata({
        owner: { kind, hash: OWNER_HASH },
        group: "core",
        treasury: TREASURY_BASE_TESTNET,
        feeBps: 500,
      });
      assertAllWithin64Bytes(encoded);

      const expected = {
        version: VIGIL_METADATA_VERSION,
        type: "open",
        owner: { kind, hash: OWNER_HASH },
        group: "core",
        treasury: TREASURY_BASE_TESTNET,
        feeBps: 500,
      };
      expect(decodeVigilMetadata(encoded)).toEqual(expected);
      expect(decodeVigilMetadata(toIndexerJson(encoded))).toEqual(expected);
    }
  });

  it("round-trips rebalance records for every MoveReason code", () => {
    const reasons: MoveReason[] = [
      { code: "not_delegated" },
      { code: "outside_group", currentPoolId: POOL_A },
      { code: "retired", retiringEpoch: 104 },
      { code: "retired", retiringEpoch: null },
      { code: "retiring", retiringEpoch: 331 },
      { code: "invalid_metrics" },
      { code: "saturated", saturation: 0.96, maxSaturation: 0.9 },
      { code: "pledge_not_met", pledge: 500_000_000_000n },
      { code: "no_blocks", epochsWithoutBlocks: 2, liveEpochs: 2 },
      { code: "better_return", currentReturn: 0.03, bestReturn: 0.0473 },
    ];

    for (const reason of reasons) {
      const fromPool = reason.code === "not_delegated" ? null : POOL_A;
      const encoded = encodeRebalanceMetadata({
        accountHash: ACCOUNT_HASH,
        fromPool,
        toPool: POOL_B,
        reason,
        epoch: 330,
      });
      assertAllWithin64Bytes(encoded);

      const decoded = decodeVigilMetadata(toIndexerJson(encoded));
      expect(decoded).toEqual({
        version: 1,
        type: "rebalance",
        accountHash: ACCOUNT_HASH,
        fromPool,
        toPool: POOL_B,
        reason,
        epoch: 330,
      });
    }
  });

  it("rejects strings exceeding 64 bytes and malformed payloads", () => {
    expect(() =>
      encodeOpenMetadata({
        owner: { kind: "key", hash: OWNER_HASH },
        group: "g".repeat(65),
        treasury: TREASURY_BASE_TESTNET,
        feeBps: 500,
      }),
    ).toThrow(/1..64 UTF-8 bytes/);

    const validOpen = toIndexerJson(
      encodeOpenMetadata({
        owner: { kind: "key", hash: OWNER_HASH },
        group: "core",
        treasury: TREASURY_BASE_TESTNET,
        feeBps: 500,
      }),
    ) as Record<string, unknown>;

    expect(() => decodeVigilMetadata(null)).toThrow();
    expect(() => decodeVigilMetadata([])).toThrow();
    expect(() => decodeVigilMetadata({ ...validOpen, v: 2 })).toThrow(/Unsupported metadata version/);
    expect(() => decodeVigilMetadata({ ...validOpen, type: "bogus" })).toThrow(/Unknown metadata type/);
    expect(() => decodeVigilMetadata({ ...validOpen, owner_kind: "multi" })).toThrow(/owner_kind/);
    expect(() => decodeVigilMetadata({ ...validOpen, owner_hash: "0x1122" })).toThrow(/28 bytes/);
    expect(() => decodeVigilMetadata({ ...validOpen, owner_hash: OWNER_HASH })).toThrow(/0x-prefixed/);
    expect(() => decodeVigilMetadata({ ...validOpen, group: "" })).toThrow(/group/);
    expect(() => decodeVigilMetadata({ ...validOpen, group: "x".repeat(65) })).toThrow(/group/);
    expect(() => decodeVigilMetadata({ ...validOpen, treasury: "0x112233" })).toThrow(/29 or 57/);
    expect(() => decodeVigilMetadata({ ...validOpen, fee_bps: -1 })).toThrow(/fee_bps/);
    expect(() => decodeVigilMetadata({ ...validOpen, fee_bps: 1.5 })).toThrow(/fee_bps/);
    expect(() => decodeVigilMetadata({ ...validOpen, note: "x" })).toThrow(/Unknown metadata field/);

    const validRebalance = toIndexerJson(
      encodeRebalanceMetadata({
        accountHash: ACCOUNT_HASH,
        fromPool: POOL_A,
        toPool: POOL_B,
        reason: { code: "retiring", retiringEpoch: 331 },
      }),
    ) as Record<string, unknown>;

    expect(() => decodeVigilMetadata({ ...validRebalance, account: "0x1234" })).toThrow(/28 bytes/);
    expect(() => decodeVigilMetadata({ ...validRebalance, to: "not-a-pool" })).toThrow(/stake pool/);
    expect(() => decodeVigilMetadata({ ...validRebalance, from: "not-a-pool" })).toThrow(/stake pool/);
    expect(() =>
      decodeVigilMetadata({ ...validRebalance, reason: { code: "made_up" } }),
    ).toThrow(/Unknown rebalance reason code/);
    expect(() =>
      decodeVigilMetadata({ ...validRebalance, reason: { code: "retiring" } }),
    ).toThrow(/retiring_epoch/);
  });
});

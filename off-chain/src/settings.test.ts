import { mConStr0, serializeData, serializePoolId } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  configsEqual,
  decodeSettings,
  launchSettings,
  settingsAddressFor,
  type SettingsDeployment,
  settingsRefFor,
  toPoolKeyHash,
  type VigilConfig,
  vigilSettingsData,
} from "./settings.js";

const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: {
    txHash: "0000000000000000000000000000000000000000000000000000000000000000",
    outputIndex: 0,
  },
  authKeyHash: "00000000000000000000000000000000000000000000000000000000",
  applyDelay: 0,
};

const OP_KEY = "22".repeat(28);
const OP_SCRIPT = "66".repeat(28);
const POOL_A = "aa".repeat(28);
const POOL_B = "bb".repeat(28);
const POOL_C = "cc".repeat(28);

// Pinned CBOR hex for VigilSettings { config: Config { operator: VerificationKey(OP_KEY),
// paused: False, groups: [Pair("core", [POOL_A])] } }, matching `sample_config()` in
// on-chain/lib/vigil/settings.test.ak and the live devnet encoding.
const PINNED_VIGIL_SETTINGS_CBOR =
  "d8799fd8799fd8799f581c" +
  OP_KEY +
  "ffd87980a144636f72659f581c" +
  POOL_A +
  "ffffff";

const PINNED_SETTINGS_DATUM_CBOR =
  "d8799f" + PINNED_VIGIL_SETTINGS_CBOR + "d87a80d87a80ff";

describe("Vigil Settings off-chain", () => {
  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773"); // "settings"
    expect(ref.address.startsWith("addr_test")).toBe(true);
    expect(settingsAddressFor(ref.policyId, 0)).toBe(ref.address);
  });

  it("binds the instance to its seed UTxO", () => {
    const other = { ...DEPLOYMENT, seedUtxo: { ...DEPLOYMENT.seedUtxo, outputIndex: 1 } };
    expect(settingsRefFor(other, 0).policyId).not.toBe(
      settingsRefFor(DEPLOYMENT, 0).policyId,
    );
  });

  it("pins VigilSettings and SettingsDatum encoding to fixed CBOR hex", () => {
    const config: VigilConfig = {
      operator: { kind: "key", hash: OP_KEY },
      paused: false,
      groups: { core: [POOL_A] },
    };
    const encodedValue = serializeData(vigilSettingsData(config), "Mesh");
    expect(encodedValue).toBe(PINNED_VIGIL_SETTINGS_CBOR);

    const encodedDatum = serializeData(
      settingsDatumToData({
        current: vigilSettingsData(config),
        next: null,
        nextApply: null,
      }),
      "Mesh",
    );
    expect(encodedDatum).toBe(PINNED_SETTINGS_DATUM_CBOR);
    expect(decodeSettings(PINNED_SETTINGS_DATUM_CBOR).state).toEqual({
      config,
      pending: null,
    });
  });

  it("encodes VigilSettings with Constr 0 wrapper matching settings_typed", () => {
    const config: VigilConfig = {
      operator: { kind: "key", hash: OP_KEY },
      paused: false,
      groups: { core: [POOL_A] },
    };
    const encoded = vigilSettingsData(config) as { alternative: number; fields: unknown[] };
    expect(encoded.alternative).toBe(0);
    expect(encoded.fields).toHaveLength(1);
    const inner = encoded.fields[0] as { alternative: number; fields: unknown[] };
    expect(inner.alternative).toBe(0);
    expect(inner.fields).toHaveLength(3);
  });

  it("round-trips VigilConfig with key/script operator, groups, and pending proposal", () => {
    const current: VigilConfig = {
      operator: { kind: "key", hash: OP_KEY },
      paused: false,
      groups: {
        core: [serializePoolId(POOL_A), POOL_B.toUpperCase()],
        eco: [POOL_C],
      },
    };
    const next: VigilConfig = {
      operator: { kind: "script", hash: OP_SCRIPT },
      paused: true,
      groups: {},
    };
    const cbor = serializeData(
      settingsDatumToData({
        current: vigilSettingsData(current),
        next: vigilSettingsData(next),
        nextApply: 1_700_000_000_000,
      }),
      "Mesh",
    );
    const decoded = decodeSettings(cbor);
    expect(decoded.state).toEqual({
      config: {
        operator: { kind: "key", hash: OP_KEY },
        paused: false,
        groups: { core: [POOL_A, POOL_B], eco: [POOL_C] },
      },
      pending: {
        config: next,
        applyAfter: 1_700_000_000_000,
      },
    });
    expect(configsEqual(current, decoded.state.config)).toBe(true);
    expect(configsEqual(current, next)).toBe(false);
  });

  it("decodes a datum with no pending proposal", () => {
    const config: VigilConfig = {
      operator: { kind: "key", hash: OP_KEY },
      paused: false,
      groups: { core: [POOL_A] },
    };
    const cbor = serializeData(
      settingsDatumToData({
        current: vigilSettingsData(config),
        next: null,
        nextApply: null,
      }),
      "Mesh",
    );
    expect(decodeSettings(cbor).state).toEqual({ config, pending: null });
  });

  it("rejects malformed or unwrapped Settings values", () => {
    const bad = serializeData(
      settingsDatumToData({ current: mConStr0([5]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(bad)).toThrow(/VigilSettings/);

    // Bare Config (3 fields directly under Constr 0, missing VigilSettings wrapper)
    const unwrapped = serializeData(
      settingsDatumToData({
        current: mConStr0([mConStr0([OP_KEY]), mConStr0([]), new Map()]),
        next: null,
        nextApply: null,
      }),
      "Mesh",
    );
    expect(() => decodeSettings(unwrapped)).toThrow(/VigilSettings/);
  });

  it("rejects Settings values with duplicate group keys", () => {
    // Hand-built Plutus CBOR: VigilSettings { config: Config { operator, paused: False,
    // groups: [("core", [POOL_A]), ("core", [POOL_B])] } } (map of 2 entries with key "core").
    const duplicateGroupsCbor =
      "d8799fd8799fd8799f581c" +
      OP_KEY +
      "ffd87980a2" +
      "44636f72659f581c" +
      POOL_A +
      "ff" +
      "44636f72659f581c" +
      POOL_B +
      "ffffff";
    const datumCbor = "d8799f" + duplicateGroupsCbor + "d87a80d87a80ff";
    expect(() => decodeSettings(datumCbor)).toThrow(/duplicate group key "core"/);
  });

  it("refuses to launch Settings with a delay that is not a non-negative integer", async () => {
    const unused = {} as never;
    for (const applyDelay of [-1, 1.5, Number.NaN]) {
      await expect(
        launchSettings({ provider: unused, wallet: unused, network: "preview", applyDelay }),
      ).rejects.toThrow(/Invalid applyDelay/);
    }
  });

  it("normalizes pool ids from bech32 and hex", () => {
    const bech32 = serializePoolId(POOL_A);
    expect(toPoolKeyHash(bech32)).toBe(POOL_A);
    expect(toPoolKeyHash(POOL_A.toUpperCase())).toBe(POOL_A);
    expect(() => toPoolKeyHash("not-a-pool")).toThrow(/Invalid stake pool id/);
  });
});

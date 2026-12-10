import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  Account,
  type AccountParams,
  calculateFee,
  DEFAULT_FEE_BPS,
  deriveAccount,
  feeOutputLovelace,
  fetchAccountStatus,
  getBundledAccountValidator,
  hasBundledBlueprint,
} from "./account.js";
import type { VigilProvider } from "./settings.js";
import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";

const bundled = hasBundledBlueprint();

const OWNER_PKH = "11".repeat(28);
const OTHER_PKH = "55".repeat(28);
const SETTINGS_POLICY = "88".repeat(28);
const TREASURY_TESTNET = serializeAddressObj(
  pubKeyAddress("44".repeat(28), "45".repeat(28), false),
  0,
);
const OTHER_TREASURY = serializeAddressObj(
  pubKeyAddress("46".repeat(28), "47".repeat(28), false),
  0,
);

const BASE_PARAMS: AccountParams = {
  ownerKeyHash: OWNER_PKH,
  settingsPolicy: SETTINGS_POLICY,
  settingsTokenName: SETTINGS_TOKEN_NAME,
  group: "core",
  feeBps: DEFAULT_FEE_BPS,
  treasury: TREASURY_TESTNET,
};

describe("Account derivation", () => {
  it.runIf(bundled)("bundles the account validator from the blueprint", () => {
    expect(getBundledAccountValidator().length).toBeGreaterThan(0);
  });

  it.runIf(bundled)("derives a stable script hash, reward address, and base address", () => {
    const first = deriveAccount(BASE_PARAMS, 0);
    const second = deriveAccount(BASE_PARAMS, 0);

    expect(first).toEqual(second);
    expect(first.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(first.rewardAddress.startsWith("stake_test17")).toBe(true);
    expect(first.baseAddress.startsWith("addr_test1")).toBe(true);

    // Base address combines the owner's payment key with the script's stake credential.
    const parts = deserializeAddress(first.baseAddress);
    expect(parts.pubKeyHash).toBe(OWNER_PKH);
    expect(parts.stakeScriptCredentialHash).toBe(first.scriptHash);
    expect(parts.stakeCredentialHash).toBe("");

    // Mainnet HRP uses stake1 / addr1 with the same script hash.
    const mainnet = deriveAccount(BASE_PARAMS, 1);
    expect(mainnet.scriptHash).toBe(first.scriptHash);
    expect(mainnet.rewardAddress.startsWith("stake17")).toBe(true);
    expect(mainnet.baseAddress.startsWith("addr1")).toBe(true);
  });

  it.runIf(bundled)("changes script hash when any parameter changes", () => {
    const base = deriveAccount(BASE_PARAMS, 0).scriptHash;
    const variants: AccountParams[] = [
      { ...BASE_PARAMS, ownerKeyHash: OTHER_PKH },
      { ...BASE_PARAMS, settingsPolicy: "99".repeat(28) },
      { ...BASE_PARAMS, settingsTokenName: "6f74686572" },
      { ...BASE_PARAMS, group: "eco" },
      { ...BASE_PARAMS, feeBps: 250 },
      { ...BASE_PARAMS, treasury: OTHER_TREASURY },
    ];
    for (const variant of variants) {
      expect(deriveAccount(variant, 0).scriptHash).not.toBe(base);
    }
  });
});

describe("Fee arithmetic (matches account.ak)", () => {
  it("matches calculate_fee boundaries including 1-lovelace round-up, zero, and clamping", () => {
    expect(calculateFee(0n, 500)).toBe(0n);
    expect(calculateFee(-10n, 500)).toBe(0n);
    expect(calculateFee(1n, 500)).toBe(1n);
    expect(calculateFee(20n, 500)).toBe(1n);
    expect(calculateFee(21n, 500)).toBe(2n);
    expect(calculateFee(100_000_000n, 500)).toBe(5_000_000n);
    expect(calculateFee(100_000_001n, 500)).toBe(5_000_001n);
    // Clamped to MAX_FEE_BPS = 1_000 (10%)
    expect(calculateFee(100_000_000n, 5_000)).toBe(10_000_000n);
    expect(calculateFee(100_000_000n, 0)).toBe(0n);
    expect(calculateFee(100_000_000n, -100)).toBe(0n);
  });

  it("raises small non-zero fees to ledger min-UTxO and omits output for zero fee", () => {
    const minUtxo = 1_034_400n;
    expect(feeOutputLovelace(0n, 500, minUtxo)).toBe(0n);
    expect(feeOutputLovelace(100_000_000n, 0, minUtxo)).toBe(0n);
    expect(feeOutputLovelace(1n, 500, minUtxo)).toBe(minUtxo);
    expect(feeOutputLovelace(10_000_000n, 500, minUtxo)).toBe(minUtxo); // fee 500k < minUtxo
    expect(feeOutputLovelace(100_000_000n, 500, minUtxo)).toBe(5_000_000n); // fee 5M > minUtxo
  });
});

describe("Account.status error handling", () => {
  it.runIf(bundled)("treats structured HTTP 404 as unregistered and rethrows unrelated errors", async () => {
    const mockAccount = (err: unknown) =>
      new Account({
        params: BASE_PARAMS,
        network: "preview",
        provider: {
          get: async () => {
            throw err;
          },
        } as unknown as VigilProvider,
      });

    // Real provider 404 (JSON string produced by Mesh's parseHttpError)
    const notFound = JSON.stringify({
      data: { status: 404, title: "Not Found" },
      headers: {},
      status: 404,
    });
    await expect(mockAccount(notFound).status()).resolves.toEqual({
      active: false,
      poolId: null,
      controlledStake: 0n,
      withdrawableRewards: 0n,
    });

    // Unrelated errors whose text happens to include "404" must surface.
    await expect(
      mockAccount(new Error("connect ECONNREFUSED 127.0.0.1:4040")).status(),
    ).rejects.toThrow(/4040/);

    const serverError = JSON.stringify({
      data: { detail: "slot 404 failed" },
      headers: {},
      status: 500,
    });
    await expect(mockAccount(serverError).status()).rejects.toBe(serverError);
  });

  const stakeAddr = "stake_test17qfrg4ncjz4ummcjx3t83y9tehh3ydzk0zg2hn00zg69v7qhsla6c";
  const poolHex = "aa".repeat(28);
  const inactive = { active: false, poolId: null, controlledStake: 0n, withdrawableRewards: 0n };
  // A real BlockfrostProvider instance whose MeshJS account call must not be used.
  const rawProvider = (get: () => Promise<unknown>) =>
    Object.assign(Object.create(BlockfrostProvider.prototype) as BlockfrostProvider, {
      get,
      fetchAccountInfo: async () => {
        throw new Error("fetchAccountInfo must not be used for Blockfrost-shaped providers");
      },
    }) as unknown as VigilProvider;

  it("reads Blockfrost-shaped providers raw, so a deregistered account is inactive", async () => {
    const registered = rawProvider(async () => ({
      active: true,
      active_epoch: 240,
      pool_id: poolHex,
      controlled_amount: "5000000",
      withdrawable_amount: "123456",
    }));
    const status = await fetchAccountStatus(registered, stakeAddr);
    expect(status.active).toBe(true);
    expect(status.poolId?.startsWith("pool1")).toBe(true);
    expect(status.controlledStake).toBe(5_000_000n);
    expect(status.withdrawableRewards).toBe(123_456n);

    // Blockfrost keeps `active_epoch` set after deregistration.
    const deregistered = rawProvider(async () => ({
      active: false,
      active_epoch: 250,
      pool_id: null,
      controlled_amount: "0",
      withdrawable_amount: "0",
    }));
    await expect(fetchAccountStatus(deregistered, stakeAddr)).resolves.toEqual(inactive);

    const notFound = rawProvider(async () => {
      throw JSON.stringify({ status: 404, data: { message: "Not Found" } });
    });
    await expect(fetchAccountStatus(notFound, stakeAddr)).resolves.toEqual(inactive);
  });

  it("uses fetchAccountInfo on Koios and treats its empty answer as unregistered", async () => {
    const koios = Object.create(KoiosProvider.prototype) as KoiosProvider;
    koios.fetchAccountInfo = async () => ({
      active: true,
      poolId: poolHex,
      balance: "5000000",
      rewards: "123456",
      withdrawals: "0",
    });
    const status = await fetchAccountStatus(koios, stakeAddr);
    expect(status.active).toBe(true);
    expect(status.controlledStake).toBe(5_000_000n);
    expect(status.withdrawableRewards).toBe(123_456n);

    koios.fetchAccountInfo = async () => {
      throw "{}";
    };
    await expect(fetchAccountStatus(koios, stakeAddr)).resolves.toEqual(inactive);
  });
});

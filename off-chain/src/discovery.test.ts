import { type IFetcher, pubKeyAddress, serializeAddressObj, serializePoolId } from "@meshsdk/core";
import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { deriveAccount, hasBundledBlueprint } from "./account.js";
import {
  discoverAccounts,
  extractLastMoveEpochs,
  fetchVigilMetadataEntries,
} from "./discovery.js";
import { encodeOpenMetadata, encodeRebalanceMetadata, VIGIL_METADATA_LABEL } from "./metadata.js";
import { settingsAddressFor } from "./settings.js";

const SETTINGS_POLICY = "88".repeat(28);
const SETTINGS_REF = {
  policyId: SETTINGS_POLICY,
  tokenName: SETTINGS_TOKEN_NAME,
  address: settingsAddressFor(SETTINGS_POLICY, 0),
};
const TREASURY = serializeAddressObj(pubKeyAddress("44".repeat(28), "45".repeat(28), false), 0);
const OWNER_1 = "11".repeat(28);
const OWNER_2 = "22".repeat(28);
const OWNER_UNREG = "33".repeat(28);

function toJson(value: unknown): unknown {
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString("hex")}`;
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = toJson(v);
    return out;
  }
  return value;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe.runIf(hasBundledBlueprint())("discoverAccounts (offline)", () => {
  const params1 = {
    ownerKeyHash: OWNER_1,
    ownerKind: "key" as const,
    settingsPolicy: SETTINGS_POLICY,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    group: "core",
    feeBps: 500,
    treasury: TREASURY,
  };
  const params2 = {
    ownerKeyHash: OWNER_2,
    ownerKind: "script" as const,
    settingsPolicy: SETTINGS_POLICY,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    group: "eco",
    feeBps: 250,
    treasury: TREASURY,
  };

  function makeAccountProvider(activeRewardAddrs: Set<string>): IFetcher {
    const poolId = serializePoolId("aa".repeat(28));
    return {
      get: async (path: string) => {
        const addr = path.replace(/^accounts\//, "");
        if (!activeRewardAddrs.has(addr)) {
          throw JSON.stringify({ status: 404, data: { message: "Not Found" } });
        }
        return {
          active: true,
          pool_id: poolId,
          controlled_amount: "10000000",
          withdrawable_amount: "0",
        };
      },
      fetchAccountInfo: async (addr: string) => {
        if (!activeRewardAddrs.has(addr)) {
          throw JSON.stringify({ status: 404, data: { message: "Not Found" } });
        }
        return {
          active: true,
          poolId,
          balance: "10000000",
          rewards: "0",
          withdrawals: "0",
        };
      },
    } as unknown as IFetcher;
  }

  it("discovers registered accounts via Blockfrost paging, filters unregistered/malformed/rebalance entries, and deduplicates", async () => {
    const derived1 = deriveAccount(params1, 0);
    const derived2 = deriveAccount(params2, 0);
    const provider = makeAccountProvider(new Set([derived1.rewardAddress, derived2.rewardAddress]));

    const open1Json = toJson(
      encodeOpenMetadata({
        owner: { kind: "key", hash: OWNER_1 },
        group: "core",
        treasury: TREASURY,
        feeBps: 500,
      }),
    );
    const open2Json = toJson(
      encodeOpenMetadata({
        owner: { kind: "script", hash: OWNER_2 },
        group: "eco",
        treasury: TREASURY,
        feeBps: 250,
      }),
    );
    const unregJson = toJson(
      encodeOpenMetadata({
        owner: { kind: "key", hash: OWNER_UNREG },
        group: "core",
        treasury: TREASURY,
        feeBps: 500,
      }),
    );
    const rebalanceJson = toJson(
      encodeRebalanceMetadata({
        accountHash: derived1.scriptHash,
        fromPool: serializePoolId("aa".repeat(28)),
        toPool: serializePoolId("bb".repeat(28)),
        reason: { code: "retiring", retiringEpoch: 331 },
      }),
    );

    // Page 1 has 100 entries (99 garbage/duplicates + open1); Page 2 has open2 + unreg + rebalance.
    const page1 = [
      { tx_hash: "tx_open1", json_metadata: open1Json },
      { tx_hash: "tx_dup1", json_metadata: open1Json },
      { tx_hash: "tx_bad", json_metadata: { v: 1, type: "open", owner_kind: "bad" } },
      ...Array.from({ length: 97 }, (_, i) => ({
        tx_hash: `tx_junk_${i}`,
        json_metadata: { unrelated: i },
      })),
    ];
    const page2 = [
      { tx_hash: "tx_open2", json_metadata: open2Json },
      { tx_hash: "tx_unreg", json_metadata: unregJson },
      { tx_hash: "tx_reb", json_metadata: rebalanceJson },
    ];

    const stubFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe(`/api/v0/metadata/txs/labels/${VIGIL_METADATA_LABEL}`);
      const page = Number(url.searchParams.get("page"));
      return jsonResponse(page === 1 ? page1 : page === 2 ? page2 : []);
    };

    const accounts = await discoverAccounts({
      provider,
      source: { kind: "blockfrost", url: "https://cardano-preprod.blockfrost.io/api/v0" },
      settingsRef: SETTINGS_REF,
      networkId: 0,
      fetch: stubFetch,
    });

    expect(accounts).toEqual([params1, params2]);
  });

  it("discovers registered accounts via Koios (/tx_by_metalabel + /tx_metadata) and Yaci Store", async () => {
    const derived1 = deriveAccount(params1, 0);
    const provider = makeAccountProvider(new Set([derived1.rewardAddress]));
    const open1Json = toJson(
      encodeOpenMetadata({
        owner: { kind: "key", hash: OWNER_1 },
        group: "core",
        treasury: TREASURY,
        feeBps: 500,
      }),
    );

    const koiosFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/tx_by_metalabel")) {
        return jsonResponse([{ tx_hash: "tx_k1" }]);
      }
      if (url.pathname.endsWith("/tx_metadata")) {
        return jsonResponse([
          { tx_hash: "tx_k1", metadata: { [String(VIGIL_METADATA_LABEL)]: open1Json } },
        ]);
      }
      return jsonResponse({}, 404);
    };

    const fromKoios = await discoverAccounts({
      provider,
      source: { kind: "koios", url: "https://preprod.koios.rest/api/v1" },
      settingsRef: SETTINGS_REF,
      networkId: 0,
      fetch: koiosFetch,
    });
    expect(fromKoios).toEqual([params1]);

    // Yaci Store: `body` as JSON string wrapped or unwrapped.
    const yaciFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe(`/api/v1/txs/metadata/labels/${VIGIL_METADATA_LABEL}`);
      return jsonResponse([
        { tx_hash: "tx_y1", body: JSON.stringify({ [String(VIGIL_METADATA_LABEL)]: open1Json }) },
      ]);
    };

    const fromYaci = await discoverAccounts({
      provider,
      source: { kind: "yaci", url: "http://localhost:8080/api/v1/" },
      settingsRef: SETTINGS_REF,
      networkId: 0,
      fetch: yaciFetch,
    });
    expect(fromYaci).toEqual([params1]);
  });

  it("extracts each account's latest rebalance epoch while ignoring malformed, undated, and future-dated entries", () => {
    const derived1 = deriveAccount(params1, 0);
    const derived2 = deriveAccount(params2, 0);
    const reb = (accountHash: string, epoch?: number) =>
      toJson(
        encodeRebalanceMetadata({
          accountHash,
          fromPool: serializePoolId("aa".repeat(28)),
          toPool: serializePoolId("bb".repeat(28)),
          reason: { code: "better_return", currentReturn: 0.03, bestReturn: 0.04 },
          epoch,
        }),
      );

    const lastMoves = extractLastMoveEpochs(
      [
        { txHash: "t1", metadata: reb(derived1.scriptHash, 325) },
        { txHash: "t2", metadata: reb(derived1.scriptHash, 329) },
        { txHash: "t3", metadata: reb(derived1.scriptHash, 999) }, // future-dated -> ignored
        { txHash: "t4", metadata: reb(derived2.scriptHash) }, // no epoch -> ignored
        { txHash: "t5", metadata: { garbage: true } },
      ],
      330,
    );

    expect(lastMoves.get(derived1.scriptHash)).toBe(329);
    expect(lastMoves.has(derived2.scriptHash)).toBe(false);
  });

  it("reports failed account status reads via onStatusError without skipping healthy accounts or closed ones", async () => {
    const derived1 = deriveAccount(params1, 0);
    const derived2 = deriveAccount(params2, 0);
    const closedParams = { ...params1, ownerKeyHash: OWNER_UNREG };
    const derivedClosed = deriveAccount(closedParams, 0);
    const notFoundParams = { ...params1, ownerKeyHash: "55".repeat(28) };
    const derivedNotFound = deriveAccount(notFoundParams, 0);

    const statusErr = new Error("timeout of 15000ms exceeded");
    const provider = {
      get: async (path: string) => {
        if (path === `accounts/${derived1.rewardAddress}`) throw statusErr;
        if (path === `accounts/${derived2.rewardAddress}`) {
          return {
            active: true,
            pool_id: null,
            controlled_amount: "5000000000",
            withdrawable_amount: "0",
          };
        }
        if (path === `accounts/${derivedClosed.rewardAddress}`) {
          return {
            active: false,
            active_epoch: 250,
            pool_id: null,
            controlled_amount: "0",
            withdrawable_amount: "0",
          };
        }
        if (path === `accounts/${derivedNotFound.rewardAddress}`) {
          throw JSON.stringify({ status: 404, data: { message: "Not Found" } });
        }
        throw new Error(`unexpected path: ${path}`);
      },
    } as unknown as IFetcher;

    const entries = [
      {
        txHash: "tx1",
        metadata: toJson(
          encodeOpenMetadata({
            owner: { kind: "key", hash: OWNER_1 },
            group: "core",
            treasury: TREASURY,
            feeBps: 500,
          }),
        ),
      },
      {
        txHash: "tx2",
        metadata: toJson(
          encodeOpenMetadata({
            owner: { kind: "script", hash: OWNER_2 },
            group: "eco",
            treasury: TREASURY,
            feeBps: 250,
          }),
        ),
      },
      {
        txHash: "tx3",
        metadata: toJson(
          encodeOpenMetadata({
            owner: { kind: "key", hash: OWNER_UNREG },
            group: "core",
            treasury: TREASURY,
            feeBps: 500,
          }),
        ),
      },
      {
        txHash: "tx4",
        metadata: toJson(
          encodeOpenMetadata({
            owner: { kind: "key", hash: "55".repeat(28) },
            group: "core",
            treasury: TREASURY,
            feeBps: 500,
          }),
        ),
      },
    ];

    const errors: Array<{ rewardAddress: string; err: unknown }> = [];
    const accounts = await discoverAccounts({
      provider,
      source: { kind: "yaci", url: "http://localhost:8080/api/v1" },
      settingsRef: SETTINGS_REF,
      networkId: 0,
      entries,
      onStatusError: (rewardAddress, err) => errors.push({ rewardAddress, err }),
    });

    expect(accounts).toEqual([params2]);
    expect(errors).toEqual([{ rewardAddress: derived1.rewardAddress, err: statusErr }]);
  });
});

describe("fetchVigilMetadataEntries read limit", () => {
  it.each([
    ["blockfrost", 100],
    ["yaci", 100],
    ["koios", 1_000],
  ] as const)(
    "refuses a partial list when %s keeps returning full pages",
    async (kind, pageSize) => {
      let requests = 0;
      const fullPage = Array.from({ length: pageSize }, () => ({
        tx_hash: "ab".repeat(32),
        json_metadata: null,
      }));
      const endless = (async () => {
        requests++;
        return jsonResponse(fullPage);
      }) as typeof fetch;

      await expect(
        fetchVigilMetadataEntries({ kind, url: "http://indexer.test" }, { fetch: endless }),
      ).rejects.toThrow(`has ${pageSize * 100} or more entries`);
      expect(requests).toBe(100);
    },
  );
});

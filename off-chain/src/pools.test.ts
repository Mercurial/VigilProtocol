import { describe, expect, it } from "vitest";

import blockfrostFixture from "./fixtures/blockfrost-pools.json" with { type: "json" };
import koiosFixture from "./fixtures/koios-pools.json" with { type: "json" };
import {
  blockfrostPoolSource,
  EPOCHS_PER_YEAR_BY_NETWORK,
  epochsPerYearForNetwork,
  koiosPoolSource,
} from "./pools.js";
import { toPoolKeyHash } from "./settings.js";

const APEX_ID = "pool107k26e3wrqxwghju2py40ngngx2qcu48ppeg7lk0cm35jl2aenx";
const ANGEL_ID = "pool1wn6a6f23ctq06udwhw27ravdpd6zcr7jlut3yez0wzdackz3222";
const RETIRING_ID = "pool19h8ak9gu37rgsdvmy5srf2v84km749fwalg4vts050tt6quzd9t";
const RETIRED_ID = "pool1547tew8vmuj0g6vj3k5jfddudextcw6hsk2hwgg6pkhk7lwphe6";
const UNKNOWN_ID = "pool1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq8a7a2d";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeKoiosStub(options?: {
  overrideInfo?: (rows: typeof koiosFixture.pool_info) => unknown[];
  overrideHistory?: Record<string, unknown[]>;
  onHistoryRequest?: (url: URL) => void;
}): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/pool_info")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { _pool_bech32_ids: string[] };
      const all = options?.overrideInfo
        ? options.overrideInfo(koiosFixture.pool_info)
        : koiosFixture.pool_info;
      const rows = (all as Array<{ pool_id_bech32: string }>).filter((r) =>
        body._pool_bech32_ids.includes(r.pool_id_bech32),
      );
      return jsonResponse(rows);
    }
    if (url.pathname.endsWith("/pool_history")) {
      options?.onHistoryRequest?.(url);
      const id = url.searchParams.get("_pool_bech32") ?? "";
      const histMap = options?.overrideHistory ?? (koiosFixture.pool_history as Record<string, unknown[]>);
      let rows = [...(histMap[id] ?? [])] as Array<{ epoch_no: number }>;
      if (url.searchParams.get("order") === "epoch_no.desc") {
        rows.sort((a, b) => Number(b.epoch_no) - Number(a.epoch_no));
      }
      const limit = Number(url.searchParams.get("limit"));
      if (Number.isFinite(limit) && limit > 0) rows = rows.slice(0, limit);
      return jsonResponse(rows);
    }
    return jsonResponse({ error: "not found" }, 404);
  };
}

function makeBlockfrostStub(options?: {
  historyOrderAsc?: boolean;
  overridePools?: Record<string, Record<string, unknown>>;
  overrideHistory?: Record<string, unknown[]>;
  historyPages?: Record<string, Array<Array<Record<string, unknown>>>>;
  retiredEndpoint?: Array<{ pool_id: string; epoch: number }> | null;
  retiringStatus?: number;
}): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api\/v0/, "");
    if (path === "/pools/retiring") {
      if (options?.retiringStatus !== undefined) {
        return jsonResponse({ error: "retiring error" }, options.retiringStatus);
      }
      return jsonResponse(blockfrostFixture.retiring);
    }
    if (path === "/pools/retired") {
      if (options?.retiredEndpoint) return jsonResponse(options.retiredEndpoint);
      // Matches Blockfrost-compatible servers without `/pools/retired`, which route it to `/pools/{id}`.
      return jsonResponse(
        { status_code: 400, error: "Bad Request", message: "Invalid or malformed pool id format." },
        400,
      );
    }

    const histMatch = /^\/pools\/([^/]+)\/history$/.exec(path);
    if (histMatch) {
      const id = histMatch[1]!;
      if (options?.historyPages?.[id]) {
        const page = Number(url.searchParams.get("page") ?? "1");
        return jsonResponse(options.historyPages[id]![page - 1] ?? []);
      }
      const rows =
        options?.overrideHistory?.[id] ??
        (blockfrostFixture.history as Record<string, unknown[]>)[id];
      if (!rows) return jsonResponse({ error: "Not Found" }, 404);
      return jsonResponse(options?.historyOrderAsc ? [...rows].reverse() : rows);
    }

    const metaMatch = /^\/pools\/([^/]+)\/metadata$/.exec(path);
    if (metaMatch) {
      const id = metaMatch[1]!;
      const meta = (blockfrostFixture.metadata as Record<string, unknown>)[id];
      if (!meta) return jsonResponse({ error: "Not Found" }, 404);
      return jsonResponse(meta);
    }

    const poolMatch = /^\/pools\/([^/]+)$/.exec(path);
    if (poolMatch) {
      const id = poolMatch[1]!;
      const pool =
        options?.overridePools?.[id] ?? (blockfrostFixture.pools as Record<string, unknown>)[id];
      if (!pool) return jsonResponse({ error: "Not Found" }, 404);
      return jsonResponse(pool);
    }

    return jsonResponse({ error: "Not Found" }, 404);
  };
}

function makeHangingFetch(): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
}

describe("koiosPoolSource (offline)", () => {
  it("converts Koios percentages to fractions, requests ordered/limited history, accepts hex pool ids, and preserves order", async () => {
    const historyUrls: URL[] = [];
    const source = koiosPoolSource("https://preprod.koios.rest/api/v1", undefined, {
      fetch: makeKoiosStub({ onHistoryRequest: (u) => historyUrls.push(u) }),
    });
    const apexHex = toPoolKeyHash(APEX_ID);
    const [apex, retiring] = await source.fetchPools([apexHex, RETIRING_ID]);

    expect(historyUrls).toHaveLength(2);
    for (const u of historyUrls) {
      expect(u.searchParams.get("order")).toBe("epoch_no.desc");
      expect(u.searchParams.get("limit")).toBe("5");
    }

    expect(apex!.id).toBe(APEX_ID);
    expect(apex!.ticker).toBe("APEX");
    expect(apex!.name).toBe("Apex Cardano Pool");
    expect(apex!.retired).toBe(false);
    expect(apex!.retiringEpoch).toBeNull();
    // Koios live_saturation is a percentage (12.27 -> 0.1227).
    expect(apex!.saturation).toBeCloseTo(0.1227, 6);
    expect(apex!.margin).toBe(0.1);
    expect(apex!.fixedCost).toBe(340_000_000n);
    expect(apex!.pledge).toBe(100_000_000_000n);
    expect(apex!.pledgeMet).toBe(true);
    // Trimmed from 6 fixture rows to default N=5, newest first, epoch_ros % -> fraction.
    expect(apex!.recent).toHaveLength(5);
    expect(apex!.recent.map((e) => e.epoch)).toEqual([328, 327, 326, 325, 324]);
    expect(apex!.recent[0]!.blocks).toBe(112);
    expect(apex!.recent[0]!.delegatorReturn).toBeCloseTo(4.80591928 / 100, 8);

    // Retiring pool with no metadata and 0 epochs of history.
    expect(retiring!.id).toBe(RETIRING_ID);
    expect(retiring!.ticker).toBeNull();
    expect(retiring!.name).toBeNull();
    expect(retiring!.retired).toBe(false);
    expect(retiring!.retiringEpoch).toBe(331);
    expect(retiring!.recent).toEqual([]);
  });

  it("flags a pool that misses its pledge and handles fewer than N epochs of history", async () => {
    const shortHistory = (koiosFixture.pool_history as Record<string, unknown[]>)[ANGEL_ID]!.slice(
      0,
      2,
    );
    const source = koiosPoolSource("https://preprod.koios.rest/api/v1", "test-token", {
      epochs: 5,
      fetch: makeKoiosStub({
        overrideInfo: (rows) =>
          rows.map((r) =>
            r.pool_id_bech32 === ANGEL_ID
              ? { ...r, pledge: "500000000000", live_pledge: "291618416910" }
              : r,
          ),
        overrideHistory: { [ANGEL_ID]: shortHistory },
      }),
    });

    const [angel] = await source.fetchPools([ANGEL_ID]);
    expect(angel!.pledge).toBe(500_000_000_000n);
    expect(angel!.pledgeMet).toBe(false);
    expect(angel!.recent).toHaveLength(2);
    expect(angel!.recent.map((e) => e.epoch)).toEqual([328, 327]);
  });

  it("rejects an unknown pool id, an HTTP error, and a timeout", async () => {
    const source = koiosPoolSource("https://preprod.koios.rest/api/v1", undefined, {
      fetch: makeKoiosStub(),
    });
    await expect(source.fetchPools([UNKNOWN_ID])).rejects.toThrow(/Unknown pool id/);

    const errSource = koiosPoolSource("https://preprod.koios.rest/api/v1", undefined, {
      fetch: async () => jsonResponse({ message: "boom" }, 500),
    });
    await expect(errSource.fetchPools([APEX_ID])).rejects.toThrow(/HTTP 500/);

    const timeoutSource = koiosPoolSource("https://preprod.koios.rest/api/v1", undefined, {
      timeoutMs: 25,
      fetch: makeHangingFetch(),
    });
    await expect(timeoutSource.fetchPools([APEX_ID])).rejects.toThrow(/timed out/i);
  });

  it("rejects non-finite numeric fields from Koios", async () => {
    const badSat = koiosPoolSource("https://preprod.koios.rest/api/v1", undefined, {
      fetch: makeKoiosStub({
        overrideInfo: (rows) =>
          rows.map((r) => (r.pool_id_bech32 === APEX_ID ? { ...r, live_saturation: "NaN" } : r)),
      }),
    });
    await expect(badSat.fetchPools([APEX_ID])).rejects.toThrow(/non-finite live_saturation/i);

    const badRos = koiosPoolSource("https://preprod.koios.rest/api/v1", undefined, {
      fetch: makeKoiosStub({
        overrideHistory: {
          [APEX_ID]: [{ epoch_no: 328, block_cnt: 10, epoch_ros: "Infinity" }],
        },
      }),
    });
    await expect(badRos.fetchPools([APEX_ID])).rejects.toThrow(/non-finite epoch_ros/i);
  });
});

describe("blockfrostPoolSource (offline)", () => {
  it("maps real Blockfrost fractions, annualised history returns, retiring and retired pools, missed pledge, and short history", async () => {
    const shortAngelHistory = (blockfrostFixture.history as Record<string, unknown[]>)[
      ANGEL_ID
    ]!.slice(0, 2);
    const source = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", "preprod_key", {
      fetch: makeBlockfrostStub({
        overrideHistory: { [ANGEL_ID]: shortAngelHistory },
      }),
    });
    const [apex, angel, retiring, retired] = await source.fetchPools([
      toPoolKeyHash(APEX_ID),
      ANGEL_ID,
      RETIRING_ID,
      RETIRED_ID,
    ]);

    expect(apex!.id).toBe(APEX_ID);
    expect(apex!.ticker).toBe("APEX");
    expect(apex!.name).toBe("Apex Cardano Pool");
    expect(apex!.retired).toBe(false);
    expect(apex!.retiringEpoch).toBeNull();
    // Blockfrost live_saturation is already a fraction.
    expect(apex!.saturation).toBeCloseTo(0.12271128, 6);
    expect(apex!.margin).toBe(0.1);
    expect(apex!.fixedCost).toBe(340_000_000n);
    expect(apex!.pledge).toBe(100_000_000_000n);
    expect(apex!.pledgeMet).toBe(true);
    expect(apex!.recent).toHaveLength(5);
    expect(apex!.recent.map((e) => e.epoch)).toEqual([329, 328, 327, 326, 325]);
    const expectedReturn =
      ((6_489_460_049 - 954_946_004) / 7_865_933_448_520) * EPOCHS_PER_YEAR_BY_NETWORK.preprod;
    expect(apex!.recent[0]!.delegatorReturn).toBeCloseTo(expectedReturn, 10);

    // ANGEL with history trimmed to 2 epochs (< default N=5).
    expect(angel!.ticker).toBe("ANGEL");
    expect(angel!.pledgeMet).toBe(true);
    expect(angel!.recent).toHaveLength(2);
    expect(angel!.recent.map((e) => e.epoch)).toEqual([329, 328]);

    // Retiring pool resolves epoch from /pools/retiring and tolerates metadata error response with null ticker/name.
    expect(retiring!.retired).toBe(false);
    expect(retiring!.retiringEpoch).toBe(331);
    expect(retiring!.ticker).toBeNull();
    expect(retiring!.name).toBeNull();
    expect(retiring!.recent).toEqual([]);

    // Retired pool falls back cleanly when `/pools/retired` returns 400 and flags live_pledge < declared_pledge.
    expect(retired!.retired).toBe(true);
    expect(retired!.retiringEpoch).toBeNull();
    expect(retired!.pledgeMet).toBe(false);
    expect(retired!.ticker).toBeNull();
    expect(retired!.name).toBeNull();

    // Hand-written case (not produced by the real server): `/pools/retired` returning HTTP 200 with epoch.
    const withRetiredEndpoint = blockfrostPoolSource(
      "https://cardano-preprod.blockfrost.io/api/v0",
      "preprod_key",
      {
        fetch: makeBlockfrostStub({
          retiredEndpoint: [{ pool_id: RETIRED_ID, epoch: 104 }],
        }),
      },
    );
    const [retiredWithEpoch] = await withRetiredEndpoint.fetchPools([RETIRED_ID]);
    expect(retiredWithEpoch!.retired).toBe(true);
    expect(retiredWithEpoch!.retiringEpoch).toBe(104);
  });

  it("pages to the newest epochs when a server ignores order=desc and returns ascending pages (hand-written)", async () => {
    // 100 epochs on page 1 (1..100 ascending) + 3 newest epochs on page 2 (101..103).
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      epoch: i + 1,
      blocks: 5,
      active_stake: "1000000000000",
      rewards: "600000000",
      fees: "100000000",
    }));
    const page2 = [101, 102, 103].map((epoch) => ({
      epoch,
      blocks: 10,
      active_stake: "1000000000000",
      rewards: "1100000000",
      fees: "100000000",
    }));

    const source = blockfrostPoolSource("https://example.invalid/api/v0", undefined, {
      epochs: 5,
      fetch: makeBlockfrostStub({
        historyPages: { [APEX_ID]: [page1, page2] },
      }),
    });

    const [apex] = await source.fetchPools([APEX_ID]);
    expect(apex!.recent.map((e) => e.epoch)).toEqual([103, 102, 101, 100, 99]);
    expect(apex!.recent[0]!.blocks).toBe(10);
    expect(apex!.recent[3]!.blocks).toBe(5);
  });

  it("rejects an unknown pool id, an HTTP error, and a timeout", async () => {
    const source = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      fetch: makeBlockfrostStub(),
    });
    await expect(source.fetchPools([UNKNOWN_ID])).rejects.toThrow(/Unknown pool id/);

    const errSource = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      fetch: async () => jsonResponse({ message: "server error" }, 502),
    });
    await expect(errSource.fetchPools([APEX_ID])).rejects.toThrow(/HTTP 502/);

    const timeoutSource = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      timeoutMs: 25,
      fetch: makeHangingFetch(),
    });
    await expect(timeoutSource.fetchPools([APEX_ID])).rejects.toThrow(/timed out/i);
  });

  it("annualises returns using network epoch length (365 on preview, 73 on preprod/mainnet) and rejects unknown networks", async () => {
    expect(epochsPerYearForNetwork("preview")).toBe(365);
    expect(epochsPerYearForNetwork("preprod")).toBe(73);
    expect(epochsPerYearForNetwork("mainnet")).toBe(73);
    expect(() => epochsPerYearForNetwork("devnet")).toThrow(/Unsupported network "devnet"/);

    const previewSource = blockfrostPoolSource("https://example.invalid/api/v0", undefined, {
      network: "preview",
      fetch: makeBlockfrostStub(),
    });
    const [apex] = await previewSource.fetchPools([APEX_ID]);
    const expectedPreview =
      ((6_489_460_049 - 954_946_004) / 7_865_933_448_520) * EPOCHS_PER_YEAR_BY_NETWORK.preview;
    expect(apex!.recent[0]!.delegatorReturn).toBeCloseTo(expectedPreview, 10);
  });

  it("rejects non-finite numeric fields and handles /pools/retiring error paths", async () => {
    const baseApex = (blockfrostFixture.pools as Record<string, Record<string, unknown>>)[APEX_ID]!;
    const badMargin = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      fetch: makeBlockfrostStub({
        overridePools: { [APEX_ID]: { ...baseApex, margin_cost: "not-a-number" } },
      }),
    });
    await expect(badMargin.fetchPools([APEX_ID])).rejects.toThrow(/non-finite margin_cost/i);

    const badBlocks = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      fetch: makeBlockfrostStub({
        overrideHistory: {
          [APEX_ID]: [{ epoch: 329, blocks: "NaN", active_stake: "1000", rewards: "10", fees: "1" }],
        },
      }),
    });
    await expect(badBlocks.fetchPools([APEX_ID])).rejects.toThrow(/non-finite blocks/i);

    // /pools/retiring HTTP 500 surfaces an explicit error.
    const retiring500 = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      fetch: makeBlockfrostStub({ retiringStatus: 500 }),
    });
    await expect(retiring500.fetchPools([RETIRING_ID])).rejects.toThrow(
      /Blockfrost \/pools\/retiring failed with HTTP 500/,
    );

    // /pools/retiring HTTP 404 degrades to empty retiring list rather than crashing.
    const retiring404 = blockfrostPoolSource("https://cardano-preprod.blockfrost.io/api/v0", undefined, {
      fetch: makeBlockfrostStub({ retiringStatus: 404 }),
    });
    const [pool] = await retiring404.fetchPools([RETIRING_ID]);
    expect(pool!.retiringEpoch).toBeNull();
  });
});

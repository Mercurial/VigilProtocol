import { serializePoolId } from "@meshsdk/core";

import type { PoolEpochMetrics, PoolMetrics } from "./optimizer.js";
import { toPoolKeyHash } from "./settings.js";
import type { SimulatorPoolsResponse } from "./simulator.js";

// Stake-pool metrics fetchers for Koios and Blockfrost-compatible endpoints.
// Uses only the global `fetch` (no Node imports; safe in browser and Node).
//
// Where Koios and Blockfrost cannot produce identical numbers:
// - `delegatorReturn`: Koios reports `epoch_ros` directly (compounded annualised
//   return over delegator stake excluding pool owners), whereas Blockfrost's
//   `/pools/{id}/history` exposes only aggregate `rewards`, `fees`, and total
//   `active_stake`, which we annualise linearly as
//   `((rewards - fees) / active_stake) * epochsPerYear` (73 on mainnet/preprod,
//   365 on preview).
// - `saturation`: Koios rounds `live_saturation` to two decimal places as a
//   percentage; Blockfrost returns a full-precision float fraction.
// - Epoch cutoff: near an epoch boundary one indexer may publish the latest
//   reward epoch slightly ahead of the other.

export const DEFAULT_RECENT_EPOCHS = 5;
export const DEFAULT_POOL_FETCH_TIMEOUT_MS = 15_000;

/** Epochs per year by Cardano network (5-day epochs on mainnet/preprod; 1-day on preview). */
export const EPOCHS_PER_YEAR_BY_NETWORK = {
  mainnet: 73,
  preprod: 73,
  preview: 365,
} as const;

export type PoolNetwork = keyof typeof EPOCHS_PER_YEAR_BY_NETWORK;

export function epochsPerYearForNetwork(network: string): number {
  if (network in EPOCHS_PER_YEAR_BY_NETWORK) {
    return EPOCHS_PER_YEAR_BY_NETWORK[network as PoolNetwork];
  }
  throw new Error(
    `Unsupported network "${network}" for annualised pool return (supported: mainnet, preprod, preview).`,
  );
}

export type PoolSource = {
  fetchPools(poolIds: string[]): Promise<PoolMetrics[]>;
};

export type PoolSourceOptions = {
  /** Cardano network (determines epochs/year for Blockfrost return annualisation; supported: mainnet, preprod, preview). */
  network?: PoolNetwork;
  /** Number of recent completed epochs to include per pool (default 5). */
  epochs?: number;
  /** Per-request timeout in milliseconds (default 15_000). */
  timeoutMs?: number;
  /** Optional custom `fetch` implementation (defaults to `globalThis.fetch`). */
  fetch?: typeof fetch;
};

function parseFiniteNumber(
  raw: unknown,
  field: string,
  poolId: string,
  defaultWhenNull?: number,
): number {
  if (raw === null || raw === undefined) {
    if (defaultWhenNull !== undefined) return defaultWhenNull;
    throw new Error(`Missing ${field} for pool ${poolId}`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid non-finite ${field} for pool ${poolId}: ${String(raw)}`);
  }
  return n;
}

function inferBlockfrostNetwork(baseUrl: string, projectId?: string): PoolNetwork {
  if (projectId) {
    for (const net of Object.keys(EPOCHS_PER_YEAR_BY_NETWORK) as PoolNetwork[]) {
      if (projectId.startsWith(net)) return net;
    }
  }
  const match = /cardano-(mainnet|preprod|preview)\b/i.exec(baseUrl);
  if (match) return match[1]!.toLowerCase() as PoolNetwork;
  return "preprod";
}

function normalizePoolId(id: string): string {
  return serializePoolId(toPoolKeyHash(id));
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

async function fetchJson<T>(
  baseUrl: string,
  path: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; body: string }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(new Error(`Pool request timed out after ${timeoutMs}ms (${path})`)),
      { once: true },
    );
  });
  timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await Promise.race([
      fetchImpl(`${baseUrl}${path}`, { ...init, signal: controller.signal }),
      abortPromise,
    ]);
    if (!res.ok) {
      const body = await Promise.race([res.text().catch(() => ""), abortPromise]);
      return { ok: false, status: res.status, body };
    }
    const data = (await Promise.race([res.json(), abortPromise])) as T;
    return { ok: true, status: res.status, data };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Pool request timed out after ${timeoutMs}ms (${path})`, { cause: err });
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type KoiosPoolInfoRow = {
  pool_id_bech32: string;
  meta_json?: { ticker?: string | null; name?: string | null } | null;
  pool_status?: string | null;
  retiring_epoch?: number | null;
  live_saturation?: number | string | null;
  margin?: number | string | null;
  fixed_cost?: string | number | null;
  pledge?: string | number | null;
  live_pledge?: string | number | null;
};

type KoiosPoolHistoryRow = {
  epoch_no: number;
  block_cnt?: number | string | null;
  epoch_ros?: number | string | null;
};

/** Create a `PoolSource` backed by a Koios REST endpoint (`POST /pool_info` + `GET /pool_history`). */
export function koiosPoolSource(
  baseUrl: string,
  token?: string,
  options?: PoolSourceOptions,
): PoolSource {
  const base = trimTrailingSlash(baseUrl);
  const recentLimit = options?.epochs ?? DEFAULT_RECENT_EPOCHS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_POOL_FETCH_TIMEOUT_MS;
  const fetchImpl = options?.fetch ?? globalThis.fetch;

  const baseHeaders: Record<string, string> = { Accept: "application/json" };
  if (token) baseHeaders.Authorization = `Bearer ${token}`;

  return {
    async fetchPools(poolIds: string[]): Promise<PoolMetrics[]> {
      if (poolIds.length === 0) return [];
      const normalized = poolIds.map(normalizePoolId);
      const uniqueIds = [...new Set(normalized)];

      const infoRes = await fetchJson<KoiosPoolInfoRow[]>(
        base,
        "/pool_info",
        {
          method: "POST",
          headers: { ...baseHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ _pool_bech32_ids: uniqueIds }),
        },
        timeoutMs,
        fetchImpl,
      );
      if (!infoRes.ok) {
        throw new Error(`Koios /pool_info failed with HTTP ${infoRes.status}: ${infoRes.body}`);
      }

      const infoById = new Map<string, KoiosPoolInfoRow>();
      for (const row of infoRes.data) {
        infoById.set(row.pool_id_bech32, row);
      }

      for (const id of uniqueIds) {
        if (!infoById.has(id)) {
          throw new Error(`Unknown pool id: ${id}`);
        }
      }

      const metricsById = new Map<string, PoolMetrics>();
      await Promise.all(
        uniqueIds.map(async (id) => {
          const info = infoById.get(id)!;
          const histRes = await fetchJson<KoiosPoolHistoryRow[]>(
            base,
            `/pool_history?_pool_bech32=${encodeURIComponent(id)}&order=epoch_no.desc&limit=${recentLimit}`,
            { method: "GET", headers: baseHeaders },
            timeoutMs,
            fetchImpl,
          );
          if (!histRes.ok) {
            throw new Error(
              `Koios /pool_history for ${id} failed with HTTP ${histRes.status}: ${histRes.body}`,
            );
          }

          const recent: PoolEpochMetrics[] = [...histRes.data]
            .map((row) => ({
              epoch: parseFiniteNumber(row.epoch_no, "epoch_no", id),
              blocks: parseFiniteNumber(row.block_cnt, "block_cnt", id, 0),
              delegatorReturn: parseFiniteNumber(row.epoch_ros, "epoch_ros", id, 0) / 100,
            }))
            .sort((a, b) => b.epoch - a.epoch)
            .slice(0, recentLimit);

          const pledge = BigInt(info.pledge ?? 0);
          const livePledge = BigInt(info.live_pledge ?? 0);
          const retiringEpoch =
            info.retiring_epoch === null || info.retiring_epoch === undefined
              ? null
              : parseFiniteNumber(info.retiring_epoch, "retiring_epoch", id);
          metricsById.set(id, {
            id,
            ticker: info.meta_json?.ticker || null,
            name: info.meta_json?.name || null,
            retired: info.pool_status === "retired",
            retiringEpoch,
            saturation: parseFiniteNumber(info.live_saturation, "live_saturation", id, 0) / 100,
            margin: parseFiniteNumber(info.margin, "margin", id, 0),
            fixedCost: BigInt(info.fixed_cost ?? 0),
            pledge,
            pledgeMet: livePledge >= pledge,
            recent,
          });
        }),
      );

      return normalized.map((id) => metricsById.get(id)!);
    },
  };
}

type BlockfrostPoolRow = {
  pool_id: string;
  live_saturation?: number | null;
  margin_cost?: number | null;
  fixed_cost?: string | number | null;
  declared_pledge?: string | number | null;
  live_pledge?: string | number | null;
  active_stake?: string | number | null;
  retirement?: string[] | null;
};

type BlockfrostMetadataRow = {
  ticker?: string | null;
  name?: string | null;
};

type BlockfrostHistoryRow = {
  epoch: number;
  blocks?: number | null;
  active_stake?: string | number | null;
  rewards?: string | number | null;
  fees?: string | number | null;
};

type BlockfrostRetirementEntry = {
  pool_id: string;
  epoch: number;
};

const BLOCKFROST_PAGE_SIZE = 100;
const BLOCKFROST_MAX_PAGES = 100;

/** Create a `PoolSource` backed by a Blockfrost or Blockfrost-compatible endpoint. */
export function blockfrostPoolSource(
  baseUrl: string,
  projectId?: string,
  options?: PoolSourceOptions,
): PoolSource {
  const base = trimTrailingSlash(baseUrl);
  const recentLimit = options?.epochs ?? DEFAULT_RECENT_EPOCHS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_POOL_FETCH_TIMEOUT_MS;
  const fetchImpl = options?.fetch ?? globalThis.fetch;
  const network = options?.network ?? inferBlockfrostNetwork(base, projectId);
  const epochsPerYear = epochsPerYearForNetwork(network);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (projectId) headers.project_id = projectId;

  async function fetchRetirementMap(
    endpoint: "/pools/retiring" | "/pools/retired",
  ): Promise<Map<string, number> | null> {
    const result = new Map<string, number>();
    for (let page = 1; page <= BLOCKFROST_MAX_PAGES; page++) {
      const res = await fetchJson<BlockfrostRetirementEntry[]>(
        base,
        `${endpoint}?count=${BLOCKFROST_PAGE_SIZE}&page=${page}`,
        { method: "GET", headers },
        timeoutMs,
        fetchImpl,
      );
      if (!res.ok) {
        // Servers without `/pools/retired` (e.g. Dolos miniBF) route it to `/pools/{id}`
        // and return 400 or 404; return null so callers can fall back to pool fields.
        if (endpoint === "/pools/retired" && (res.status === 400 || res.status === 404)) {
          return null;
        }
        if (res.status === 404) return result;
        throw new Error(`Blockfrost ${endpoint} failed with HTTP ${res.status}: ${res.body}`);
      }
      for (const entry of res.data) {
        result.set(entry.pool_id, Number(entry.epoch));
      }
      if (res.data.length < BLOCKFROST_PAGE_SIZE) break;
    }
    return result;
  }

  async function fetchPoolHistory(id: string): Promise<PoolEpochMetrics[]> {
    const firstRes = await fetchJson<BlockfrostHistoryRow[]>(
      base,
      `/pools/${encodeURIComponent(id)}/history?count=${BLOCKFROST_PAGE_SIZE}&page=1&order=desc`,
      { method: "GET", headers },
      timeoutMs,
      fetchImpl,
    );
    if (!firstRes.ok) {
      if (firstRes.status === 404) return [];
      throw new Error(
        `Blockfrost /pools/${id}/history failed with HTTP ${firstRes.status}: ${firstRes.body}`,
      );
    }

    const rows: BlockfrostHistoryRow[] = [...firstRes.data];
    if (firstRes.data.length === BLOCKFROST_PAGE_SIZE) {
      // Do not assume `order=desc` is honoured by every Blockfrost-compatible server:
      // if page 1 came back ascending, page to the end to reach the newest epochs.
      const honouredDesc =
        Number(firstRes.data[0]!.epoch) >
        Number(firstRes.data[firstRes.data.length - 1]!.epoch);
      if (!honouredDesc || rows.length < recentLimit) {
        for (let page = 2; page <= BLOCKFROST_MAX_PAGES; page++) {
          const nextRes = await fetchJson<BlockfrostHistoryRow[]>(
            base,
            `/pools/${encodeURIComponent(id)}/history?count=${BLOCKFROST_PAGE_SIZE}&page=${page}&order=desc`,
            { method: "GET", headers },
            timeoutMs,
            fetchImpl,
          );
          if (!nextRes.ok) {
            if (nextRes.status === 404) break;
            throw new Error(
              `Blockfrost /pools/${id}/history failed with HTTP ${nextRes.status}: ${nextRes.body}`,
            );
          }
          rows.push(...nextRes.data);
          if (nextRes.data.length < BLOCKFROST_PAGE_SIZE) break;
          if (honouredDesc && rows.length >= recentLimit) break;
        }
      }
    }

    return rows
      .map((row) => ({ row, epoch: parseFiniteNumber(row.epoch, "epoch", id) }))
      .sort((a, b) => b.epoch - a.epoch)
      .slice(0, recentLimit)
      .map(({ row, epoch }) => {
        const blocks = parseFiniteNumber(row.blocks, "blocks", id, 0);
        const activeStake = parseFiniteNumber(row.active_stake, "active_stake", id, 0);
        const rewards = parseFiniteNumber(row.rewards, "rewards", id, 0);
        const fees = parseFiniteNumber(row.fees, "fees", id, 0);
        const delegatorRewards = Math.max(0, rewards - fees);
        const delegatorReturn =
          activeStake > 0 ? (delegatorRewards / activeStake) * epochsPerYear : 0;
        if (!Number.isFinite(delegatorReturn)) {
          throw new Error(`Invalid non-finite delegatorReturn for pool ${id} epoch ${epoch}`);
        }
        return { epoch, blocks, delegatorReturn };
      });
  }

  return {
    async fetchPools(poolIds: string[]): Promise<PoolMetrics[]> {
      if (poolIds.length === 0) return [];
      const normalized = poolIds.map(normalizePoolId);
      const uniqueIds = [...new Set(normalized)];

      const rawPools = new Map<string, BlockfrostPoolRow>();
      const rawMeta = new Map<string, BlockfrostMetadataRow>();
      const rawHistory = new Map<string, PoolEpochMetrics[]>();

      await Promise.all(
        uniqueIds.map(async (id) => {
          const poolRes = await fetchJson<BlockfrostPoolRow>(
            base,
            `/pools/${encodeURIComponent(id)}`,
            { method: "GET", headers },
            timeoutMs,
            fetchImpl,
          );
          if (!poolRes.ok) {
            if (poolRes.status === 404) {
              throw new Error(`Unknown pool id: ${id}`);
            }
            throw new Error(
              `Blockfrost /pools/${id} failed with HTTP ${poolRes.status}: ${poolRes.body}`,
            );
          }
          rawPools.set(id, poolRes.data);

          const [metaRes, history] = await Promise.all([
            fetchJson<BlockfrostMetadataRow>(
              base,
              `/pools/${encodeURIComponent(id)}/metadata`,
              { method: "GET", headers },
              timeoutMs,
              fetchImpl,
            ),
            fetchPoolHistory(id),
          ]);
          if (metaRes.ok) {
            rawMeta.set(id, metaRes.data);
          } else if (metaRes.status === 404) {
            rawMeta.set(id, {});
          } else {
            throw new Error(
              `Blockfrost /pools/${id}/metadata failed with HTTP ${metaRes.status}: ${metaRes.body}`,
            );
          }
          rawHistory.set(id, history);
        }),
      );

      const withRetirement = uniqueIds.filter(
        (id) => (rawPools.get(id)!.retirement?.length ?? 0) > 0,
      );
      const retiringMap =
        withRetirement.length > 0
          ? ((await fetchRetirementMap("/pools/retiring")) ?? new Map<string, number>())
          : new Map<string, number>();
      const unresolvedRetired = withRetirement.filter((id) => !retiringMap.has(id));
      const retiredMap =
        unresolvedRetired.length > 0 ? await fetchRetirementMap("/pools/retired") : new Map<string, number>();

      const metricsById = new Map<string, PoolMetrics>();
      for (const id of uniqueIds) {
        const pool = rawPools.get(id)!;
        const meta = rawMeta.get(id)!;
        const pledge = BigInt(pool.declared_pledge ?? 0);
        const livePledge = BigInt(pool.live_pledge ?? 0);

        let retired = false;
        let retiringEpoch: number | null = null;
        if (retiringMap.has(id)) {
          retiringEpoch = retiringMap.get(id)!;
        } else if (retiredMap !== null && retiredMap.has(id)) {
          retired = true;
          retiringEpoch = retiredMap.get(id)!;
        } else if (
          retiredMap === null &&
          (pool.retirement?.length ?? 0) > 0 &&
          BigInt(pool.active_stake ?? 0) === 0n
        ) {
          retired = true;
        }

        metricsById.set(id, {
          id,
          ticker: meta.ticker || null,
          name: meta.name || null,
          retired,
          retiringEpoch,
          saturation: parseFiniteNumber(pool.live_saturation, "live_saturation", id, 0),
          margin: parseFiniteNumber(pool.margin_cost, "margin_cost", id, 0),
          fixedCost: BigInt(pool.fixed_cost ?? 0),
          pledge,
          pledgeMet: livePledge >= pledge,
          recent: rawHistory.get(id) ?? [],
        });
      }

      return normalized.map((id) => metricsById.get(id)!);
    },
  };
}

/** Create a `PoolSource` backed by the local devnet pool simulator (`GET /pools`). */
export function simulatorPoolSource(
  baseUrl: string,
  options?: PoolSourceOptions,
): PoolSource {
  const base = trimTrailingSlash(baseUrl);
  const recentLimit = options?.epochs ?? DEFAULT_RECENT_EPOCHS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_POOL_FETCH_TIMEOUT_MS;
  const fetchImpl = options?.fetch ?? globalThis.fetch;

  return {
    async fetchPools(poolIds: string[]): Promise<PoolMetrics[]> {
      if (poolIds.length === 0) return [];
      const normalized = poolIds.map(normalizePoolId);
      const res = await fetchJson<SimulatorPoolsResponse>(
        base,
        "/pools",
        { method: "GET", headers: { Accept: "application/json" } },
        timeoutMs,
        fetchImpl,
      );
      if (!res.ok) {
        throw new Error(`Devnet pool simulator /pools failed with HTTP ${res.status}: ${res.body}`);
      }
      if (!Array.isArray(res.data?.pools)) {
        throw new Error("Devnet pool simulator returned an invalid /pools payload");
      }

      const byId = new Map<string, PoolMetrics>();
      for (const row of res.data.pools) {
        const id = normalizePoolId(row.id);
        const retiringEpoch =
          row.retiringEpoch === null || row.retiringEpoch === undefined
            ? null
            : parseFiniteNumber(row.retiringEpoch, "retiringEpoch", id);
        const recent: PoolEpochMetrics[] = (Array.isArray(row.recent) ? row.recent : [])
          .map((e) => ({
            epoch: parseFiniteNumber(e.epoch, "epoch", id),
            blocks: parseFiniteNumber(e.blocks, "blocks", id, 0),
            delegatorReturn: parseFiniteNumber(e.delegatorReturn, "delegatorReturn", id, 0),
          }))
          .sort((a, b) => b.epoch - a.epoch)
          .slice(0, recentLimit);
        byId.set(id, {
          id,
          ticker: row.ticker || null,
          name: row.name || null,
          retired: Boolean(row.retired),
          retiringEpoch,
          saturation: parseFiniteNumber(row.saturation, "saturation", id, 0),
          margin: parseFiniteNumber(row.margin, "margin", id, 0),
          fixedCost: BigInt(row.fixedCost ?? 0),
          pledge: BigInt(row.pledge ?? 0),
          pledgeMet: Boolean(row.pledgeMet),
          recent,
        });
      }

      return normalized.map((id) => {
        const m = byId.get(id);
        if (!m) throw new Error(`Unknown pool id: ${id}`);
        return m;
      });
    },
  };
}

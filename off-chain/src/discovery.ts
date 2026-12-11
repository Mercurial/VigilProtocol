import type { IFetcher } from "@meshsdk/core";

import { type AccountParams, deriveAccount, fetchAccountStatus } from "./account.js";
import { decodeVigilMetadata, VIGIL_METADATA_LABEL } from "./metadata.js";
import type { SettingsRef } from "./settings.js";

// On-chain account discovery and activity lookup via metadata label 84445.
// Uses only the global `fetch` (no Node imports; safe in browser and Node).

export const DEFAULT_DISCOVERY_TIMEOUT_MS = 15_000;

export type MetadataLabelSource =
  | { kind: "blockfrost"; url: string; projectId?: string }
  | { kind: "koios"; url: string; token?: string }
  | { kind: "yaci"; url: string };

export type RawMetadataEntry = {
  txHash: string;
  metadata: unknown;
};

export type FetchMetadataOptions = {
  timeoutMs?: number;
  fetch?: typeof fetch;
};

const BLOCKFROST_PAGE_SIZE = 100;
const KOIOS_PAGE_SIZE = 1_000;
// One read covers at most this many pages. Past that it fails instead of
// returning a partial list, which would hide later accounts and moves.
const MAX_PAGES = 100;

function tooManyEntries(limit: number): Error {
  return new Error(
    `Metadata label ${VIGIL_METADATA_LABEL} has ${limit} or more entries, past what one read covers; ` +
      "refusing to continue with a partial list.",
  );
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
      () => reject(new Error(`Metadata request timed out after ${timeoutMs}ms (${path})`)),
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
      throw new Error(`Metadata request timed out after ${timeoutMs}ms (${path})`, { cause: err });
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function unwrapLabelPayload(raw: unknown): unknown {
  let payload = raw;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    !("v" in payload) &&
    String(VIGIL_METADATA_LABEL) in payload
  ) {
    return (payload as Record<string, unknown>)[String(VIGIL_METADATA_LABEL)];
  }
  return payload;
}

/**
 * List all transaction metadata entries under label `84445` from the configured
 * provider (`Blockfrost`, `Koios`, or `Yaci Store`). Throws when the label holds
 * more entries than one read covers, rather than return a partial list.
 */
export async function fetchVigilMetadataEntries(
  source: MetadataLabelSource,
  options?: FetchMetadataOptions,
): Promise<RawMetadataEntry[]> {
  const base = trimTrailingSlash(source.url);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
  const fetchImpl = options?.fetch ?? globalThis.fetch;
  const label = String(VIGIL_METADATA_LABEL);

  if (source.kind === "blockfrost") {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (source.projectId) headers.project_id = source.projectId;
    const entries: RawMetadataEntry[] = [];
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) throw tooManyEntries(MAX_PAGES * BLOCKFROST_PAGE_SIZE);
      const res = await fetchJson<Array<{ tx_hash: string; json_metadata: unknown }>>(
        base,
        `/metadata/txs/labels/${label}?count=${BLOCKFROST_PAGE_SIZE}&page=${page}`,
        { method: "GET", headers },
        timeoutMs,
        fetchImpl,
      );
      if (!res.ok) {
        if (res.status === 404) break;
        throw new Error(`Blockfrost metadata query failed with HTTP ${res.status}: ${res.body}`);
      }
      for (const row of res.data) {
        entries.push({ txHash: row.tx_hash, metadata: unwrapLabelPayload(row.json_metadata) });
      }
      if (res.data.length < BLOCKFROST_PAGE_SIZE) break;
    }
    return entries;
  }

  if (source.kind === "koios") {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (source.token) headers.Authorization = `Bearer ${source.token}`;
    const txHashes: string[] = [];
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw tooManyEntries(MAX_PAGES * KOIOS_PAGE_SIZE);
      const offset = page * KOIOS_PAGE_SIZE;
      const res = await fetchJson<Array<{ tx_hash: string }>>(
        base,
        `/tx_by_metalabel?_label=${label}&offset=${offset}&limit=${KOIOS_PAGE_SIZE}`,
        { method: "GET", headers },
        timeoutMs,
        fetchImpl,
      );
      if (!res.ok) {
        throw new Error(`Koios /tx_by_metalabel failed with HTTP ${res.status}: ${res.body}`);
      }
      for (const row of res.data) txHashes.push(row.tx_hash);
      if (res.data.length < KOIOS_PAGE_SIZE) break;
    }
    if (txHashes.length === 0) return [];

    const entries: RawMetadataEntry[] = [];
    for (let i = 0; i < txHashes.length; i += KOIOS_PAGE_SIZE) {
      const batch = txHashes.slice(i, i + KOIOS_PAGE_SIZE);
      const res = await fetchJson<
        Array<{ tx_hash: string; metadata?: Record<string, unknown> | null }>
      >(
        base,
        "/tx_metadata",
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ _tx_hashes: batch }),
        },
        timeoutMs,
        fetchImpl,
      );
      if (!res.ok) {
        throw new Error(`Koios /tx_metadata failed with HTTP ${res.status}: ${res.body}`);
      }
      for (const row of res.data) {
        entries.push({ txHash: row.tx_hash, metadata: unwrapLabelPayload(row.metadata?.[label]) });
      }
    }
    return entries;
  }

  // Yaci Store serves `GET /txs/metadata/labels/{label}` (1-indexed pagination).
  const headers: Record<string, string> = { Accept: "application/json" };
  const entries: RawMetadataEntry[] = [];
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) throw tooManyEntries(MAX_PAGES * BLOCKFROST_PAGE_SIZE);
    const res = await fetchJson<
      Array<{ tx_hash: string; body?: unknown; json_metadata?: unknown }>
    >(
      base,
      `/txs/metadata/labels/${label}?count=${BLOCKFROST_PAGE_SIZE}&page=${page}`,
      { method: "GET", headers },
      timeoutMs,
      fetchImpl,
    );
    if (!res.ok) {
      if (res.status === 404) break;
      throw new Error(`Yaci metadata query failed with HTTP ${res.status}: ${res.body}`);
    }
    if (!Array.isArray(res.data) || res.data.length === 0) break;
    for (const row of res.data) {
      entries.push({
        txHash: row.tx_hash,
        metadata: unwrapLabelPayload(row.json_metadata ?? row.body),
      });
    }
    if (res.data.length < BLOCKFROST_PAGE_SIZE) break;
  }
  return entries;
}

export type DiscoverAccountsInput = {
  provider: IFetcher;
  source: MetadataLabelSource;
  settingsRef: SettingsRef;
  networkId: 0 | 1;
  compiledCode?: string;
  /** Pre-fetched label `84445` entries to avoid querying the indexer twice in one pass. */
  entries?: readonly RawMetadataEntry[];
  /** Called when an account status read fails (not called for closed or unregistered accounts). */
  onStatusError?: (rewardAddress: string, err: unknown) => void;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

/**
 * Extract the most recent operator rebalance epoch per account script hash from
 * label `84445` entries. Malformed entries, entries without an `epoch`, and
 * future-dated entries (`epoch > currentEpoch`) are ignored.
 */
export function extractLastMoveEpochs(
  entries: readonly RawMetadataEntry[],
  currentEpoch?: number,
): Map<string, number> {
  const result = new Map<string, number>();
  for (const entry of entries) {
    try {
      const parsed = decodeVigilMetadata(entry.metadata);
      if (parsed.type !== "rebalance" || parsed.epoch === undefined) continue;
      if (currentEpoch !== undefined && parsed.epoch > currentEpoch) continue;
      const prev = result.get(parsed.accountHash);
      if (prev === undefined || parsed.epoch > prev) {
        result.set(parsed.accountHash, parsed.epoch);
      }
    } catch {
      continue;
    }
  }
  return result;
}

/**
 * Discover registered Vigil accounts announced under metadata label `84445`.
 *
 * Metadata is unauthenticated: every candidate is rebuilt against `settingsRef`
 * and kept only if its derived stake credential is currently registered on chain.
 * Malformed entries, duplicates, and unregistered accounts are silently skipped.
 */
export async function discoverAccounts(
  input: DiscoverAccountsInput,
): Promise<AccountParams[]> {
  const entries =
    input.entries ??
    (await fetchVigilMetadataEntries(input.source, {
      timeoutMs: input.timeoutMs,
      fetch: input.fetch,
    }));

  const seen = new Set<string>();
  const discovered: AccountParams[] = [];

  for (const entry of entries) {
    let params: AccountParams;
    let derived: ReturnType<typeof deriveAccount>;
    try {
      const parsed = decodeVigilMetadata(entry.metadata);
      if (parsed.type !== "open") continue;
      params = {
        ownerKeyHash: parsed.owner.hash,
        ownerKind: parsed.owner.kind,
        settingsPolicy: input.settingsRef.policyId,
        settingsTokenName: input.settingsRef.tokenName,
        group: parsed.group,
        feeBps: parsed.feeBps,
        treasury: parsed.treasury,
      };
      derived = deriveAccount(params, input.networkId, input.compiledCode);
    } catch {
      continue;
    }

    if (seen.has(derived.scriptHash)) continue;
    seen.add(derived.scriptHash);

    try {
      const status = await fetchAccountStatus(input.provider, derived.rewardAddress);
      if (status.active) {
        discovered.push(params);
      }
    } catch (err) {
      input.onStatusError?.(derived.rewardAddress, err);
      continue;
    }
  }

  return discovered;
}

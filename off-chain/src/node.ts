import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  type BuiltTx,
  customNetwork,
  type IFetcher,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { Account, type AccountParams } from "./account.js";
import { demeterUrl, isValidDemeterApiKey } from "./demeter.js";
import type { MetadataLabelSource } from "./discovery.js";
import {
  blockfrostPoolSource,
  koiosPoolSource,
  type PoolSource,
  type PoolSourceOptions,
  simulatorPoolSource,
} from "./pools.js";
import {
  chainTime,
  fetchLatestBlock,
  ProtocolSettings,
  type SettingsDeployment,
} from "./settings.js";

// Node-only helpers: reading configuration from the environment, persisting the
// Settings deployment and account params, and wiring up a provider + wallet.
// Importing this in a browser bundle would pull in `node:fs` (via dotenv);
// frontends import the package root ("." → ./account + ./settings + ./optimizer),
// which already carries the bundled blueprint, and build their own BrowserWallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

const KOIOS_PUBLIC_URLS: Record<Network, string> = {
  mainnet: "https://api.koios.rest/api/v1",
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
};

const KOIOS_NETWORK_BY_URL: Record<string, "api" | "preprod" | "preview"> = {
  "https://api.koios.rest/api/v1": "api",
  "https://preprod.koios.rest/api/v1": "preprod",
  "https://preview.koios.rest/api/v1": "preview",
};

export { demeterUrl, isValidDemeterApiKey };

// How this project reaches the chain (precedence):
//   1. INDEXER_URL (shared ../.env) -> local Yaci devnet
//   2. BLOCKFROST_PROJECT_ID        -> blockfrost.io for CARDANO_NETWORK
//   3. BLOCKFROST_URL               -> Blockfrost-compatible endpoint by URL
//   4. KOIOS_URL or KOIOS_TOKEN     -> Koios (token optional; URL defaults by network)
//   5. DEMETER_API_KEY              -> Demeter Blockfrost-compatible API
export type ChainProvider = BlockfrostProvider | KoiosProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | {
      kind: "blockfrost";
      url: string;
      projectId?: string;
      source: "blockfrost" | "blockfrost-url" | "demeter";
    }
  | { kind: "koios"; url: string; token?: string };

export type ProviderEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
};

export type VigilEnv = ProviderEnv & {
  mnemonic: string[];
};

export type ProviderEnvResult =
  | { ok: true; env: ProviderEnv }
  | { ok: false; missing: string[] };

export type EnvResult =
  | { ok: true; env: VigilEnv }
  | { ok: false; missing: string[] };

/** Non-secret label identifying the active provider kind. */
export function providerKindLabel(config: ProviderConfig): string {
  return config.kind === "blockfrost" ? config.source : config.kind;
}

/**
 * Load network and chain-provider configuration without requiring `MNEMONIC`.
 * Used by read-only commands (`provider-check`, `pools`).
 */
export function loadProviderEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): ProviderEnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preview").trim() as Network;
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  const blockfrostProjectId = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  const blockfrostUrl = (process.env.BLOCKFROST_URL ?? "").trim();
  const koiosUrl = (process.env.KOIOS_URL ?? "").trim();
  const koiosToken = (process.env.KOIOS_TOKEN ?? "").trim();
  const demeterKey = (process.env.DEMETER_API_KEY ?? "").trim();

  const missing: string[] = [];
  const validNetwork = network in NETWORK_IDS;
  if (!validNetwork) {
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");
  }
  const effectiveNetwork: Network = validNetwork ? network : "preview";

  let provider: ProviderConfig | undefined;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else if (blockfrostProjectId) {
    if (validNetwork && !blockfrostProjectId.startsWith(effectiveNetwork)) {
      missing.push(
        `BLOCKFROST_PROJECT_ID must match CARDANO_NETWORK=${effectiveNetwork}`,
      );
    }
    provider = {
      kind: "blockfrost",
      source: "blockfrost",
      url: `https://cardano-${effectiveNetwork}.blockfrost.io/api/v0`,
      projectId: blockfrostProjectId,
    };
  } else if (blockfrostUrl) {
    provider = {
      kind: "blockfrost",
      source: "blockfrost-url",
      url: blockfrostUrl,
    };
  } else if (koiosUrl || koiosToken) {
    provider = {
      kind: "koios",
      url: koiosUrl || KOIOS_PUBLIC_URLS[effectiveNetwork],
      token: koiosToken || undefined,
    };
  } else if (demeterKey) {
    provider = {
      kind: "blockfrost",
      source: "demeter",
      url: demeterUrl(effectiveNetwork, demeterKey),
    };
  } else {
    missing.push(
      "chain provider (set one of INDEXER_URL, BLOCKFROST_PROJECT_ID, BLOCKFROST_URL, KOIOS_URL/KOIOS_TOKEN, or DEMETER_API_KEY)",
    );
  }

  if (missing.length > 0 || !provider) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network: effectiveNetwork,
      networkId: NETWORK_IDS[effectiveNetwork],
      provider,
    },
  };
}

/**
 * Load configuration from the environment, including `MNEMONIC` for signing
 * transactions. Reads the given dotenv files without overriding `process.env`.
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  const base = loadProviderEnv(envFiles);
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const missing = base.ok ? [] : [...base.missing];
  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0 || !base.ok) return { ok: false, missing };

  return {
    ok: true,
    env: {
      ...base.env,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
    },
  };
}

/** Per-request HTTP timeout applied to Node chain providers so no stalled call hangs forever. */
export const PROVIDER_HTTP_TIMEOUT_MS = 15_000;
const YACI_ADMIN_TIMEOUT_MS = 30_000;

type ProviderWithAxios = {
  _axiosInstance?: { defaults?: { timeout?: number } };
  _adminAxiosInstance?: { defaults?: { timeout?: number } };
};

function applyProviderTimeout(
  provider: ChainProvider,
  timeoutMs = PROVIDER_HTTP_TIMEOUT_MS,
): ChainProvider {
  const withAxios = provider as unknown as ProviderWithAxios;
  if (withAxios._axiosInstance?.defaults) {
    withAxios._axiosInstance.defaults.timeout = timeoutMs;
  }
  if (withAxios._adminAxiosInstance?.defaults) {
    withAxios._adminAxiosInstance.defaults.timeout = YACI_ADMIN_TIMEOUT_MS;
  }
  return provider;
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return applyProviderTimeout(
      config.adminUrl
        ? new YaciProvider(config.url, config.adminUrl)
        : new YaciProvider(config.url),
    );
  }
  if (config.kind === "koios") {
    const normalizedUrl = config.url.replace(/\/+$/, "");
    const publicNetwork = KOIOS_NETWORK_BY_URL[normalizedUrl];
    if (publicNetwork) {
      // MeshJS 2.0.1 sends `Authorization: Bearer undefined` when KoiosProvider is
      // constructed with a URL and no token; the network-name path omits the header.
      return applyProviderTimeout(
        config.token
          ? new KoiosProvider(publicNetwork, config.token)
          : new KoiosProvider(publicNetwork),
      );
    }
    if (config.token) {
      // MeshJS 2.0.1 accepts `(baseUrl, token)` at runtime, though its .d.ts omits `token`.
      const KoiosUrlCtor = KoiosProvider as unknown as new (
        baseUrl: string,
        token: string,
      ) => KoiosProvider;
      return applyProviderTimeout(new KoiosUrlCtor(config.url, config.token));
    }
    const provider = new KoiosProvider(config.url);
    // MeshJS 2.0.1 sets `Authorization: Bearer undefined` on custom-URL KoiosProvider
    // when no token is given; strip that header so unauthenticated endpoints work.
    const axiosHeaders = (
      provider as unknown as {
        _axiosInstance?: { defaults?: { headers?: Record<string, unknown> } };
      }
    )._axiosInstance?.defaults?.headers;
    if (axiosHeaders?.Authorization === "Bearer undefined") {
      delete axiosHeaders.Authorization;
    }
    return applyProviderTimeout(provider);
  }
  return applyProviderTimeout(
    config.projectId
      ? new BlockfrostProvider(config.projectId)
      : new BlockfrostProvider(config.url),
  );
}

const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function isUnreachableError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur !== undefined && cur !== null; depth++) {
    if (typeof cur === "string") {
      const text = cur;
      return (
        text.includes("XMLHttpRequest is not defined") ||
        text.includes("fetch failed") ||
        [...UNREACHABLE_CODES].some((code) => text.includes(code))
      );
    }
    if (typeof cur === "object") {
      const obj = cur as { message?: unknown; code?: unknown; cause?: unknown };
      if (typeof obj.code === "string" && UNREACHABLE_CODES.has(obj.code)) return true;
      if (typeof obj.message === "string") {
        const msg = obj.message;
        if (
          msg.includes("XMLHttpRequest is not defined") ||
          msg === "fetch failed" ||
          msg.includes("request timed out") ||
          [...UNREACHABLE_CODES].some((code) => msg.includes(code))
        ) {
          return true;
        }
      }
      cur = obj.cause;
    } else {
      break;
    }
  }
  return false;
}

function isEmptyObjectError(err: unknown): boolean {
  if (typeof err === "string") return err.trim() === "{}";
  if (err instanceof Error) {
    if (err.message.trim() === "{}") return true;
    return err.cause !== undefined && isEmptyObjectError(err.cause);
  }
  if (err !== null && typeof err === "object") {
    const obj = err as { message?: unknown };
    if (typeof obj.message === "string" && obj.message.trim() === "{}") return true;
  }
  return false;
}

/**
 * Convert an unreachable-provider error (such as MeshJS's `XMLHttpRequest is not defined`
 * or Node's `fetch failed`) or MeshJS's empty `{}` provider error into a plain
 * error naming only the provider kind, never a URL (URLs can carry keys).
 */
export function formatProviderError(err: unknown, config: ProviderConfig): Error {
  if (isUnreachableError(err)) {
    return new Error(`Could not reach ${providerKindLabel(config)} provider.`, { cause: err });
  }
  if (isEmptyObjectError(err)) {
    return new Error(
      `The ${providerKindLabel(config)} provider returned an empty error. Try again in a few seconds.`,
      { cause: err },
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Construct a `PoolSource` matching the active provider and network.
 * On a local Yaci devnet, returns the simulator source when `simulatorUrl` or
 * `VIGIL_POOL_SIMULATOR_URL` is set, and `null` otherwise.
 */
export function createPoolSource(
  env: ProviderEnv,
  options?: PoolSourceOptions & { simulatorUrl?: string },
): PoolSource | null {
  const { provider, network } = env;
  const opts: PoolSourceOptions = { network, ...options };
  if (provider.kind === "yaci") {
    const simUrl = (options?.simulatorUrl ?? process.env.VIGIL_POOL_SIMULATOR_URL ?? "").trim();
    return simUrl ? simulatorPoolSource(simUrl, opts) : null;
  }
  if (provider.kind === "koios") return koiosPoolSource(provider.url, provider.token, opts);
  return blockfrostPoolSource(provider.url, provider.projectId, opts);
}

/** Construct a `MetadataLabelSource` matching the active provider. */
export function createMetadataLabelSource(config: ProviderConfig): MetadataLabelSource {
  if (config.kind === "yaci") return { kind: "yaci", url: config.url };
  if (config.kind === "koios") {
    return { kind: "koios", url: config.url, token: config.token };
  }
  return { kind: "blockfrost", url: config.url, projectId: config.projectId };
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: ProviderEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await fetchLatestBlock(provider);
  const slot = Number(block.slot);
  const time = Number(block.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * Where the Settings deployment is persisted. It names public chain data (a
 * seed UTxO and a key hash), so committing it is safe; it is per network, and
 * a reset devnet needs a fresh `just settings-init`.
 */
export const DEPLOYMENT_FILE = "settings.json";

/** Where the CLI persists the current account's public parameters. */
export const ACCOUNT_FILE = "account.json";

export function loadDeployment(path = DEPLOYMENT_FILE): SettingsDeployment | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as SettingsDeployment;
}

export function saveDeployment(
  deployment: SettingsDeployment,
  path = DEPLOYMENT_FILE,
): void {
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
}

export function loadAccountParams(path = ACCOUNT_FILE): AccountParams | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as AccountParams;
}

export function saveAccountParams(
  params: AccountParams,
  path = ACCOUNT_FILE,
): void {
  writeFileSync(path, `${JSON.stringify(params, null, 2)}\n`);
}

/**
 * Wire up a provider (Yaci devnet or Demeter, per the environment) and a
 * mnemonic-backed MeshWallet. The wallet is initialized and ready to use.
 */
export async function createWalletFromEnv(env: VigilEnv): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  // The wallet and the contracts share this one provider object on purpose:
  // MeshWallet reads its UTxOs through the provider's shared cache (kept for
  // 10 s), and a submit clears that cache, so the next build sees the UTxOs
  // the last one spent as gone.
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return { wallet, provider };
}

/**
 * Wire up the provider, the wallet, and the Settings instance in `deployment`.
 * Backend convenience; a frontend constructs ProtocolSettings directly with
 * its own wallet.
 */
export async function createSettingsFromEnv(options: {
  env: VigilEnv;
  deployment: SettingsDeployment;
}): Promise<{
  settings: ProtocolSettings;
  wallet: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
}> {
  const { env, deployment } = options;
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const settings = new ProtocolSettings({ provider, wallet, network, deployment });
  return { settings, wallet, provider, network };
}

/**
 * Wire up the provider, wallet, network, and a Vigil `Account`. Pass an
 * existing `{ wallet, provider, network }` to reuse an active connection.
 */
export async function createAccountFromEnv(options: {
  env: VigilEnv;
  params: AccountParams;
  wallet?: MeshWallet;
  provider?: ChainProvider;
  network?: NetworkInput;
}): Promise<{
  account: Account;
  wallet: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
}> {
  const conn =
    options.wallet && options.provider
      ? { wallet: options.wallet, provider: options.provider }
      : await createWalletFromEnv(options.env);
  const network = options.network ?? (await resolveNetwork(options.env, conn.provider));
  const account = new Account({
    params: options.params,
    provider: conn.provider,
    network,
    wallet: conn.wallet,
  });
  return { account, wallet: conn.wallet, provider: conn.provider, network };
}

/** Sign with the payer and submit; surface any underlying ledger rejection reason. */
export async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  try {
    await built.submit();
  } catch (err) {
    const cause = err instanceof Error ? err.cause : undefined;
    if (cause !== undefined) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Transaction rejected: ${detail}`, { cause: err });
    }
    throw err;
  }
  return built.txHash;
}

const DEFAULT_ATTEMPT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

export type WaitOptions = {
  /** Per-attempt timeout in ms (default 15_000). */
  attemptTimeoutMs?: number;
  /** Delay between attempts in ms (default 2_000). */
  intervalMs?: number;
  /** Abort waiting immediately when signalled. */
  signal?: AbortSignal;
  /** Called with the latest status string after each incomplete attempt, and `undefined` on success. */
  onStatus?: (status: string | undefined) => void;
};

export type PollOptions<T> = WaitOptions & {
  /** Format an incomplete value for status and timeout messages. */
  formatValue?: (value: T) => string;
};

export function abortError(signal: AbortSignal, fallback: string): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(signal.reason !== undefined ? String(signal.reason) : fallback);
}

export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal, "Aborted"));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal!, "Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function withAttemptTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  let onAbort: (() => void) | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: attempt timed out after ${ms}ms`)), ms);
    if (signal) {
      onAbort = () => reject(abortError(signal, `${label}: aborted`));
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  return Promise.race([promise, guard]).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  });
}

/**
 * Poll `fn` until `done(value)` returns true or `timeoutMs` elapses. Each
 * attempt has its own timeout (`attemptTimeoutMs`) and is retried after
 * `intervalMs`. Calls `onStatus(undefined)` when `done` succeeds.
 */
export async function pollUntil<T>(
  label: string,
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
  options?: PollOptions<T>,
): Promise<T> {
  const attemptTimeoutMs = options?.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const intervalMs = options?.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const signal = options?.signal;
  const deadline = Date.now() + timeoutMs;
  let last = "no attempts";

  while (true) {
    if (signal?.aborted) throw abortError(signal, `${label}: aborted (${last})`);
    const left = deadline - Date.now();
    if (left <= 0) break;

    try {
      const value = await withAttemptTimeout(
        fn(),
        Math.max(1, Math.min(attemptTimeoutMs, left)),
        label,
        signal,
      );
      if (signal?.aborted) throw abortError(signal, `${label}: aborted (${last})`);
      if (done(value)) {
        options?.onStatus?.(undefined);
        return value;
      }
      const rendered = options?.formatValue ? options.formatValue(value) : String(value);
      last = `last=${rendered}`;
    } catch (err) {
      if (signal?.aborted) throw err;
      last = `lastError=${err instanceof Error ? err.message : String(err)}`;
    }
    options?.onStatus?.(last);

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await wait(Math.min(intervalMs, remaining), signal);
  }
  throw new Error(`${label}: timed out after ${timeoutMs}ms (${last})`);
}

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). Indexers
 * return 404 for a not-yet-included tx, so errors and hung attempts are retried
 * until `timeoutMs`. With `address`, also wait until that address lists the
 * tx's outputs: a public indexer can serve a tx before its address index
 * catches up, and the next command would see a stale wallet.
 */
export async function waitForTx(
  provider: IFetcher,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
  options?: WaitOptions,
): Promise<void> {
  await pollUntil(
    `tx ${txHash}`,
    async () =>
      (await provider.fetchUTxOs(txHash)).length > 0 &&
      (address === undefined ||
        (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash)),
    Boolean,
    timeoutMs,
    options,
  );
}

/**
 * Wait until the chain (its latest block) reaches `time` (POSIX ms), so a
 * validity range starting there is accepted. Sleeps until `time` first, so
 * `timeoutMs` only bounds how far the chain may lag behind the clock. Each
 * query has its own timeout and is retried until then.
 */
export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
  options?: WaitOptions,
): Promise<void> {
  const ahead = time - Date.now();
  if (ahead > 0) await wait(ahead, options?.signal);
  await pollUntil(
    `chain time >= ${time}`,
    () => chainTime(provider),
    (t) => t >= time,
    timeoutMs,
    options,
  );
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op on Demeter (use a pre-funded wallet
 * there). Requires YACI_ADMIN_URL to have been published to ../.env by the
 * devnet's `just dev`.
 *
 * `ada` is the amount in **ADA** (Yaci's topup unit), not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}

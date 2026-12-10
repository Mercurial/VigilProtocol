import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  type BuiltTx,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { Account, type AccountParams } from "./account.js";
import { chainTime, ProtocolSettings, type SettingsDeployment } from "./settings.js";

// Node-only helpers: reading configuration from the environment, persisting the
// Settings deployment and account params, and wiring up a provider + wallet.
// Importing this in a browser bundle would pull in `node:fs` (via dotenv);
// frontends import the package root ("." → ./account + ./settings + ./optimizer),
// which already carries the bundled blueprint, and build their own BrowserWallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env, which is the cardano-init interface contract's connection
// seam — this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is
//     needed, and the devnet's faucet (YACI_ADMIN_URL) can fund wallets.
//   • INDEXER_URL absent → Demeter's Blockfrost-compatible API, which needs
//     DEMETER_API_KEY.
export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string };

export type VigilEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
};

export type EnvResult =
  | { ok: true; env: VigilEnv }
  | { ok: false; missing: string[] };

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for CARDANO_NETWORK + the infrastructure connection details,
 * and the gitignored `.env.local` for secrets) without overriding anything
 * already set in `process.env`.
 *
 * Connecting to a local devnet (INDEXER_URL set): requires MNEMONIC.
 * Connecting to Demeter (INDEXER_URL absent): requires DEMETER_API_KEY and
 * MNEMONIC. CARDANO_NETWORK is optional (preview | preprod | mainnet;
 * default preview).
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preview") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS))
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  // The connection seam: a local devnet (INDEXER_URL) wins over Demeter.
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey) missing.push("DEMETER_API_KEY (or start a local devnet: INDEXER_URL)");
    provider = {
      kind: "blockfrost",
      url: demeterUrl(network in NETWORK_IDS ? network : "preview", apiKey),
    };
  }

  // A signing wallet is needed in both modes.
  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  // A URL (not a project id) selects Mesh's custom-endpoint mode.
  return new BlockfrostProvider(config.url);
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: VigilEnv,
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
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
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
  /** Called with the latest value or error string after each incomplete attempt. */
  onStatus?: (status: string) => void;
};

function abortError(signal: AbortSignal, fallback: string): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(signal.reason !== undefined ? String(signal.reason) : fallback);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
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

async function pollUntil<T>(
  label: string,
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
  options?: WaitOptions,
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
      if (done(value)) return value;
      last = `last=${String(value)}`;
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
  provider: ChainProvider,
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

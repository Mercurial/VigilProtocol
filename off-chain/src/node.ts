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

// Node-only helpers: environment loading, persisting Settings/Account JSON,
// wiring up provider + wallet, and transaction confirmation helpers.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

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
 * Load configuration from the environment. Reads `../.env` (shared connection
 * seam), `.env.local` (gitignored secrets), and `.env` without overriding
 * variables already set in `process.env`.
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
  if (!(network in NETWORK_IDS)) {
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");
  }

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
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  return new BlockfrostProvider(config.url);
}

/**
 * Resolve the network to build for. A public network is named directly; a local
 * devnet uses `customNetwork` derived from `/genesis` and `/blocks/latest`.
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
    // Keep devnet defaults if /genesis is unavailable.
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

export const DEPLOYMENT_FILE = "settings.json";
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
 * Create a shared provider and initialized mnemonic-backed MeshWallet.
 * Sharing one provider keeps MeshWallet's UTxO cache cleared on submit.
 */
export async function createWalletFromEnv(env: VigilEnv): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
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

/** Connect provider, wallet, network, and Settings instance from env. */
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

/** Connect provider, wallet, network, and Account from env. */
export async function createAccountFromEnv(options: {
  env: VigilEnv;
  params: AccountParams;
}): Promise<{
  account: Account;
  wallet: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
}> {
  const { env, params } = options;
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const account = new Account({ params, provider, network, wallet });
  return { account, wallet, provider, network };
}

/** Sign with the payer and submit; surface the ledger rejection reason on failure. */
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until a submitted tx is indexed (and visible at `address` if given). */
export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await provider.fetchUTxOs(txHash)).length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash))
      ) {
        return;
      }
    } catch {
      // not indexed yet
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/** Wait until the latest block time reaches `time` (POSIX ms). */
export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(2000);
  }
}

/** Fund an address from the local Yaci devnet faucet (amount in ADA). No-op elsewhere. */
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

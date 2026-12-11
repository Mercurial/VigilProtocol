import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  certificate,
  deserializeAddress,
  MeshWallet,
  serializePoolId,
  serializeRewardAddress,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";

import { Account, DEFAULT_FEE_BPS, hasBundledBlueprint } from "./account.js";
import {
  createProvider,
  type ProviderEnv,
  resolveNetwork,
  signAndSubmit,
  waitForTx,
} from "./node.js";
import {
  launchSettings,
  settingsRefFor,
  toPoolKeyHash,
  type VigilConfig,
} from "./settings.js";
import {
  DEFAULT_DEVNET_SEED,
  DEVNET_COOLDOWN_EPOCHS,
  DEVNET_GROUP_TICKERS,
  DEVNET_POOL_NAMES,
  type DevnetPoolRecord,
  type DevnetPublicConfig,
  type DevnetRebalanceExUnits,
  seededSimulatedPoolParams,
  SIMULATED_POOL_TICKERS,
} from "./simulator.js";

// Devnet setup (`vigil devnet-setup`): registers 28 non-producing pools on top of the
// 4 real producing pools, launches Settings with 3 groups (core=16, solo=8, green=8),
// measures operator rebalance execution units against the largest group (core), and
// writes public config + private run keys under `devnet/.run/`.

const POOL_BATCH_SIZE = 7;

type ProducerEntry = {
  ticker: string;
  name: string;
  poolId: string;
  poolHash: string;
  margin: number;
  fixedCost: string;
  pledge: string;
  port?: number;
};

export type DevnetRunKeys = {
  operatorMnemonic: string[];
};

export type DevnetSetupOptions = {
  env: ProviderEnv;
  producersPath: string;
  outDir: string;
  seed?: string;
};

async function freshWallet(provider: YaciProvider): Promise<{
  wallet: MeshWallet;
  address: string;
  pkh: string;
  stakeHash: string;
  words: string[];
}> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const decoded = deserializeAddress(address);
  if (!decoded.pubKeyHash) throw new Error("Generated wallet has no payment key hash");
  return {
    wallet,
    address,
    pkh: decoded.pubKeyHash,
    stakeHash: decoded.stakeCredentialHash || decoded.pubKeyHash,
    words,
  };
}

async function addressLovelace(provider: YaciProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address).catch(() => []);
  return utxos.reduce((sum, u) => {
    const coin = u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";
    return sum + BigInt(coin);
  }, 0n);
}

async function waitBalanceAtLeast(
  provider: YaciProvider,
  address: string,
  target: bigint,
  timeoutMs = 45_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastBalance = 0n;
  let lastErr: string | null = null;
  while (Date.now() < deadline) {
    try {
      const utxos = await provider.fetchAddressUTxOs(address);
      lastBalance = utxos.reduce((sum, u) => {
        const coin = u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";
        return sum + BigInt(coin);
      }, 0n);
      lastErr = null;
      if (lastBalance >= target) return;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise<void>((r) => setTimeout(r, 1_000));
  }
  throw new Error(
    `Timed out waiting for faucet top-up on ${address} (have ${lastBalance}, want >=${target}${
      lastErr ? `, lastError: ${lastErr}` : ""
    })`,
  );
}

async function fundSequential(
  provider: YaciProvider,
  address: string,
  adaAmounts: readonly string[],
): Promise<void> {
  for (const ada of adaAmounts) {
    const before = await addressLovelace(provider, address);
    const target = before + BigInt(ada) * 1_000_000n;
    await provider.addressTopup(address, ada);
    await waitBalanceAtLeast(provider, address, target);
  }
}

async function readDevnetTiming(adminUrl: string): Promise<{
  epochLengthSec: number;
  slotLengthSec: number;
}> {
  try {
    const res = await fetch(`${adminUrl.replace(/\/+$/, "")}/local-cluster/api/admin/devnet`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const info = (await res.json()) as { epochLength?: number; slotLength?: number };
      const slotLengthSec =
        typeof info.slotLength === "number" && info.slotLength > 0 ? info.slotLength : 1;
      const epochLengthSec =
        typeof info.epochLength === "number" && info.epochLength > 0
          ? Math.round(info.epochLength * slotLengthSec)
          : 60;
      return { epochLengthSec, slotLengthSec };
    }
  } catch {
    // Fall back to default devnet timing when admin endpoint is unavailable.
  }
  return { epochLengthSec: 60, slotLengthSec: 1 };
}

function loadProducers(producersPath: string): DevnetPoolRecord[] {
  if (!existsSync(producersPath)) {
    throw new Error(
      `Producing pools file not found at ${producersPath}. Run devnet/scripts/start-producers.sh first.`,
    );
  }
  const parsed = JSON.parse(readFileSync(producersPath, "utf-8")) as unknown;
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`Invalid producers list in ${producersPath}`);
  }
  return parsed.map((row: ProducerEntry) => {
    const hash = toPoolKeyHash(row.poolHash || row.poolId);
    const id = serializePoolId(hash);
    return {
      id,
      hash,
      ticker: String(row.ticker).toUpperCase(),
      name: String(row.name || DEVNET_POOL_NAMES[row.ticker] || row.ticker),
      producing: true,
      margin: Number(row.margin),
      fixedCost: String(row.fixedCost),
      pledge: String(row.pledge),
    };
  });
}

export async function runDevnetSetup(options: DevnetSetupOptions): Promise<{
  config: DevnetPublicConfig;
  configPath: string;
  keysPath: string;
}> {
  if (options.env.provider.kind !== "yaci") {
    throw new Error(
      "devnet-setup only runs against a local Yaci devnet (INDEXER_URL must be set).",
    );
  }
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain and off-chain first: just build-on-chain build-off-chain",
    );
  }

  const seed = (options.seed ?? process.env.VIGIL_DEVNET_SEED ?? DEFAULT_DEVNET_SEED).trim();
  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const producingPools = loadProducers(options.producersPath);
  const adminUrl = options.env.provider.adminUrl ?? "http://localhost:10000";
  const timing = await readDevnetTiming(adminUrl);

  const provider = createProvider(options.env.provider);
  if (!(provider instanceof YaciProvider)) {
    throw new Error("Expected YaciProvider for devnet-setup");
  }
  const network = await resolveNetwork(options.env, provider);

  const admin = await freshWallet(provider);
  const operator = await freshWallet(provider);
  const treasuryAddress = (await freshWallet(provider)).address;

  // Persist only the operator key needed by devnet-service (mode 0600, gitignored);
  // admin is used only during setup and treasury needs only its address.
  const keysPath = resolve(outDir, "keys.json");
  const keys: DevnetRunKeys = {
    operatorMnemonic: operator.words,
  };
  writeFileSync(keysPath, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });

  console.log("[devnet-setup] Funding admin and operator wallets from devnet faucet...");
  // Admin needs 28 * 500 ADA pool deposits + Settings UTxO + fees.
  await fundSequential(provider, admin.address, ["10", "20000"]);
  await fundSequential(provider, operator.address, ["10", "5000"]);

  const protoParams = await provider.fetchProtocolParameters();
  const minPoolCost = BigInt(protoParams.minPoolCost ?? "340000000");
  const adminRewardAddr = serializeRewardAddress(admin.stakeHash, false, 0);

  console.log(
    `[devnet-setup] Registering ${SIMULATED_POOL_TICKERS.length} additional stake pools ` +
      `(${Math.ceil(SIMULATED_POOL_TICKERS.length / POOL_BATCH_SIZE)} batched transactions)...`,
  );

  const simulatedPools: DevnetPoolRecord[] = [];
  for (let start = 0; start < SIMULATED_POOL_TICKERS.length; start += POOL_BATCH_SIZE) {
    const batchTickers = SIMULATED_POOL_TICKERS.slice(start, start + POOL_BATCH_SIZE);
    const coldWallets: MeshWallet[] = [];
    const certs = [];

    for (let j = 0; j < batchTickers.length; j++) {
      const ticker = batchTickers[j]!;
      const idx = start + j + 1;
      const cold = await freshWallet(provider);
      coldWallets.push(cold.wallet);

      const seeded = seededSimulatedPoolParams(ticker, seed);
      const cost = seeded.fixedCost > minPoolCost ? seeded.fixedCost : minPoolCost;
      const marginBps = Math.max(1, Math.round(seeded.margin * 10_000));
      const vrfKeyHash = `20${idx.toString(16).padStart(2, "0")}${"ab".repeat(30)}`;

      certs.push(
        certificate.poolRegistration({
          params: {
            operator: cold.pkh,
            vrfKeyHash,
            pledge: seeded.pledge.toString(),
            cost: cost.toString(),
            margin: [marginBps, 10_000],
            rewardAddress: adminRewardAddr,
            owners: [admin.stakeHash],
            relays: [],
          },
        }),
      );

      simulatedPools.push({
        id: serializePoolId(cold.pkh),
        hash: cold.pkh.toLowerCase(),
        ticker,
        name: DEVNET_POOL_NAMES[ticker] ?? `${ticker} Pool`,
        producing: false,
        margin: marginBps / 10_000,
        fixedCost: cost.toString(),
        pledge: seeded.pledge.toString(),
      });
    }

    const builder = new TxBuilder({ network, provider });
    const built = await builder.build(certs, { payer: admin.wallet });
    await built.sign({ signers: [admin.wallet, ...coldWallets] });
    await built.submit();
    await waitForTx(provider, built.txHash, admin.address, 60_000, { intervalMs: 1_500 });
  }

  const allPools: DevnetPoolRecord[] = [...producingPools, ...simulatedPools];
  const byTicker = new Map<string, DevnetPoolRecord>();
  for (const p of allPools) byTicker.set(p.ticker, p);

  const groups: Record<string, string[]> = {};
  for (const [groupId, tickers] of Object.entries(DEVNET_GROUP_TICKERS)) {
    groups[groupId] = tickers.map((t) => {
      const pool = byTicker.get(t);
      if (!pool) throw new Error(`Missing pool "${t}" for group "${groupId}"`);
      return pool.hash;
    });
  }

  const initialConfig: VigilConfig = {
    operator: { kind: "key", hash: operator.pkh },
    paused: false,
    groups,
  };

  console.log(
    `[devnet-setup] Launching Settings (groups: ${Object.entries(groups)
      .map(([g, ids]) => `${g}=${ids.length}`)
      .join(", ")})...`,
  );
  // 10 ADA safely covers min-UTxO for the 32-pool inline Settings datum (and any future proposal).
  const launch = await launchSettings({
    provider,
    wallet: admin.wallet,
    network,
    applyDelay: 0,
    config: initialConfig,
    minUtxoLovelace: 10_000_000n,
  });
  const settingsTx = await signAndSubmit(launch.built);
  await waitForTx(provider, settingsTx, admin.address, 60_000, { intervalMs: 1_500 });
  const settingsRef = settingsRefFor(launch.deployment, 0);

  // Measure execution units once for an operator rebalance against the largest group (`core`, 16 pools).
  // Open a throwaway probe account, build the rebalance to read exact evaluated ExUnits, then close it
  // immediately so it is deregistered and never picked up by account discovery.
  let rebalanceExUnits: DevnetRebalanceExUnits | undefined;
  const north = byTicker.get("NORTH");
  const tide = byTicker.get("TIDE");
  if (north && tide) {
    const probeAccount = new Account({
      params: {
        ownerKeyHash: admin.pkh,
        settingsPolicy: settingsRef.policyId,
        settingsTokenName: settingsRef.tokenName,
        group: "core",
        feeBps: DEFAULT_FEE_BPS,
        treasury: treasuryAddress,
      },
      provider,
      network,
      wallet: admin.wallet,
    });
    const probeOpenTx = await signAndSubmit(await probeAccount.open(north.id, admin.wallet));
    await waitForTx(provider, probeOpenTx, admin.address, 60_000, { intervalMs: 1_500 });

    const rebalBuilt = await probeAccount.rebalance(tide.id, operator.wallet);
    const maxTxExMem = Number(protoParams.maxTxExMem ?? 14_000_000);
    const maxTxExSteps = Number(protoParams.maxTxExSteps ?? 10_000_000_000);
    const mem = Number(rebalBuilt.exUnits.mem);
    const steps = Number(rebalBuilt.exUnits.steps);
    rebalanceExUnits = {
      group: "core",
      poolCount: groups.core?.length ?? 0,
      mem,
      steps,
      maxTxExMem,
      maxTxExSteps,
    };
    const memPct = ((mem / maxTxExMem) * 100).toFixed(2);
    const stepPct = ((steps / maxTxExSteps) * 100).toFixed(2);
    console.log(
      `[devnet-setup] Operator rebalance ExUnits (core, ${rebalanceExUnits.poolCount} pools): ` +
        `mem=${mem}/${maxTxExMem} (${memPct}%), steps=${steps}/${maxTxExSteps} (${stepPct}%)`,
    );

    const probeCloseTx = await signAndSubmit(await probeAccount.close(admin.wallet));
    await waitForTx(provider, probeCloseTx, admin.address, 60_000, { intervalMs: 1_500 });
  }

  const config: DevnetPublicConfig = {
    network: "preprod",
    isDevnet: true,
    epochLengthSec: timing.epochLengthSec,
    slotLengthSec: timing.slotLengthSec,
    cooldownEpochs: DEVNET_COOLDOWN_EPOCHS,
    seed,
    deployment: {
      ...launch.deployment,
      network: "preprod",
      treasury: treasuryAddress,
      feeBps: DEFAULT_FEE_BPS,
    },
    settingsPolicy: settingsRef.policyId,
    settingsAddress: settingsRef.address,
    operatorKeyHash: operator.pkh,
    groups,
    pools: allPools,
    rebalanceExUnits,
  };

  const configPath = resolve(outDir, "config.json");
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  console.log(
    `[devnet-setup] Ready: ${allPools.length} pools (${producingPools.length} producing, ` +
      `${simulatedPools.length} non-producing), Settings ${settingsRef.policyId}, wrote ${configPath}`,
  );
  return { config, configPath, keysPath };
}

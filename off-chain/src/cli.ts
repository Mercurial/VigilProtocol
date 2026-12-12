import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { deserializeAddress } from "@meshsdk/core";

import {
  type AccountParams,
  calculateFee,
  DEFAULT_FEE_BPS,
  deriveAccount,
  fetchAccountStatus,
  getBundledAccountValidator,
  hasBundledBlueprint,
} from "./account.js";
import { startDevnetService } from "./devnetService.js";
import { runDevnetSetup } from "./devnetSetup.js";
import {
  discoverAccounts,
  extractLastMoveEpochs,
  fetchVigilMetadataEntries,
} from "./discovery.js";
import {
  ACCOUNT_FILE,
  createAccountFromEnv,
  createMetadataLabelSource,
  createPoolSource,
  createProvider,
  createSettingsFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  formatProviderError,
  loadAccountParams,
  loadDeployment,
  loadEnv,
  loadProviderEnv,
  type ProviderEnv,
  providerKindLabel,
  resolveNetwork,
  saveAccountParams,
  saveDeployment,
  signAndSubmit,
  topupOnDevnet,
  type VigilEnv,
  wait,
  waitForTx,
  waitUntil,
} from "./node.js";
import {
  DEFAULT_MIN_STAKE_LOVELACE,
  DEFAULT_OPERATOR_THRESHOLDS,
  type OperatorPassReport,
  type OperatorThresholds,
  runOperatorPass,
} from "./operator.js";
import {
  checkPoolEligibility,
  decideRebalance,
  DEFAULT_OPTIMIZER_THRESHOLDS,
  formatDecision,
  formatIneligibility,
  hasNoRecentBlocks,
  scorePool,
} from "./optimizer.js";
import {
  configsEqual,
  decodeSettings,
  fetchLatestBlock,
  findSettingsUtxo,
  launchSettings,
  MAINNET_MIN_APPLY_DELAY_MS,
  settingsRefFor,
  toPoolKeyHash,
  type VigilConfig,
} from "./settings.js";

// CLI entry point for Vigil off-chain commands:
//   status
//   provider-check <stake-address>
//   pools <group> | pools --pools <id,id,...>
//   settings-init --delay <ms> [--operator <pkh>] [--paused true|false] [--groups <json>] [--group <id=p1,p2>]
//   settings-set  [--operator <pkh>] [--paused true|false] [--groups <json>] [--group <id=p1,p2>]
//   open <group> <pool> [--treasury <addr>] [--fee-bps <n>]
//   deposit <lovelace>
//   reclaim [lovelace]  (omit to reclaim all with fee from reclaimed funds; partial reclaim needs wallet ADA for fee)
//   rebalance <pool> [--owner <pkh>] [--group <id>] [--treasury <addr>] [--fee-bps <n>]
//   operator [--treasury <addr>] [--min-fee-bps <n>] [--min-stake <lovelace>] [--dry-run] [--accounts <file>] [--every <seconds>] [--max-saturation <n>] [--live-epochs <n>] [--recent-epochs <n>] [--min-improvement <n>] [--cooldown-epochs <n>]
//   withdraw [--allow-zero]
//   close

const USAGE = {
  status: "usage: status",
  providerCheck: "usage: provider-check <stake-address>",
  pools: "usage: pools <group> | pools --pools <id,id,...>",
  settingsInit:
    "usage: settings-init --delay <ms> [--operator <pkh>] [--paused true|false] [--groups <json>] [--group <id=p1,p2>]",
  settingsSet:
    "usage: settings-set [--operator <pkh>] [--paused true|false] [--groups <json>] [--group <id=p1,p2>]",
  open: "usage: open <group> <pool> [--treasury <addr>] [--fee-bps <n>]",
  deposit: "usage: deposit <lovelace>",
  reclaim:
    "usage: reclaim [lovelace]\n" +
    "  Omit <lovelace> to reclaim everything (fee paid from reclaimed funds).\n" +
    "  Pass <lovelace> for a partial reclaim (needs some ADA in the wallet for the fee).",
  rebalance:
    "usage: rebalance <pool> [--owner <pkh>] [--group <id>] [--treasury <addr>] [--fee-bps <n>]",
  operator:
    "usage: operator [--treasury <addr>] [--min-fee-bps <n>] [--min-stake <lovelace>] " +
    "[--dry-run] [--accounts <file>] [--every <seconds>] " +
    "[--max-saturation <n>] [--live-epochs <n>] [--recent-epochs <n>] [--min-improvement <n>] [--cooldown-epochs <n>]",
  withdraw: "usage: withdraw [--allow-zero]",
  close: "usage: close",
  devnetSetup:
    "usage: devnet-setup [--producers <path>] [--out-dir <dir>] [--seed <seed>]",
  devnetService:
    "usage: devnet-service [--dir <dir>] [--port <n>] [--interval <seconds>] [--chain-verified]",
} as const;

type ArgSpec = {
  usage: string;
  minPos?: number;
  maxPos?: number;
  valueFlags?: readonly string[];
  booleanFlags?: readonly string[];
};

type ParsedFlags = {
  positionals: string[];
  values: Map<string, string[]>;
  booleans: Set<string>;
};

function parseArgs(args: string[], spec: ArgSpec): ParsedFlags {
  const allowedValues = new Set(spec.valueFlags ?? []);
  const allowedBooleans = new Set(spec.booleanFlags ?? []);
  const positionals: string[] = [];
  const values = new Map<string, string[]>();
  const booleans = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (allowedBooleans.has(key)) {
        if (eq >= 0) throw new Error(`Flag --${key} takes no value\n${spec.usage}`);
        booleans.add(key);
        continue;
      }
      if (!allowedValues.has(key)) {
        throw new Error(`Unknown flag --${key}\n${spec.usage}`);
      }
      const val = eq >= 0 ? arg.slice(eq + 1) : args[++i];
      if (val === undefined) throw new Error(`Missing value for --${key}\n${spec.usage}`);
      const list = values.get(key) ?? [];
      list.push(val);
      values.set(key, list);
    } else if (arg.startsWith("-") && !/^-\d+$/.test(arg)) {
      throw new Error(`Unknown flag ${arg}\n${spec.usage}`);
    } else {
      if (arg.trim() === "") {
        throw new Error(`Empty argument\n${spec.usage}`);
      }
      positionals.push(arg);
    }
  }
  const minPos = spec.minPos ?? 0;
  const maxPos = spec.maxPos ?? minPos;
  if (positionals.length < minPos) {
    throw new Error(`Missing required argument\n${spec.usage}`);
  }
  if (positionals.length > maxPos) {
    throw new Error(`Unexpected argument "${positionals[maxPos]}"\n${spec.usage}`);
  }
  return { positionals, values, booleans };
}

function lastFlag(flags: ParsedFlags, name: string): string | undefined {
  const list = flags.values.get(name);
  return list?.[list.length - 1];
}

function parseBool(raw: string, flag: string): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`--${flag} expects "true" or "false", got "${raw}"`);
}

function parseGroupsPatch(flags: ParsedFlags, base: Record<string, string[]>): Record<string, string[]> {
  let groups: Record<string, string[]> = { ...base };
  const jsonRaw = lastFlag(flags, "groups");
  if (jsonRaw !== undefined) {
    const parsed = JSON.parse(jsonRaw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error('--groups must be a JSON object, e.g. \'{"core":["pool1..."]}\'');
    }
    groups = {};
    for (const [id, pools] of Object.entries(parsed)) {
      if (!Array.isArray(pools) || !pools.every((p) => typeof p === "string")) {
        throw new Error(`--groups entry "${id}" must be an array of pool ids`);
      }
      groups[id] = pools.map(toPoolKeyHash);
    }
  }
  for (const spec of flags.values.get("group") ?? []) {
    const eq = spec.indexOf("=");
    if (eq <= 0) throw new Error(`--group expects <id>=<pool1,pool2>, got "${spec}"`);
    const id = spec.slice(0, eq);
    const rhs = spec.slice(eq + 1).trim();
    groups[id] = rhs === "" ? [] : rhs.split(",").map((p) => toPoolKeyHash(p));
  }
  return groups;
}

function requireProviderEnv(): ProviderEnv {
  const env = loadProviderEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }
  return env.env;
}

function requireEnv(): VigilEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }
  return env.env;
}

function requireDeployment() {
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: just settings-init --delay <ms>`,
    );
  }
  return deployment;
}

function requireAccountParams(): AccountParams {
  const params = loadAccountParams();
  if (params === null) {
    throw new Error(`No account configured (${ACCOUNT_FILE} missing). Open one first: just open ...`);
  }
  return params;
}

async function printStatus(args: string[]): Promise<void> {
  parseArgs(args, { usage: USAGE.status });
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }

  const validator = getBundledAccountValidator();
  console.log("Bundled on-chain blueprint:");
  console.log(`  account: ${validator.length} hex chars`);
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }

  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  just settings-init --delay <ms>");
    return;
  }

  const { settings, provider, network, wallet } = await createSettingsFromEnv({
    env: env.env,
    deployment,
  });
  try {
    const state = await settings.read();
    console.log("Settings:");
    console.log(`  policy:   ${settings.ref.policyId}`);
    console.log(`  operator: ${state.config.operator.kind}:${state.config.operator.hash}`);
    console.log(`  paused:   ${state.config.paused}`);
    console.log(`  groups:   ${JSON.stringify(state.config.groups)}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending:  apply after ${at}`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }

  const accountParams = loadAccountParams();
  if (accountParams !== null) {
    const { account } = await createAccountFromEnv({
      env: env.env,
      params: accountParams,
      wallet,
      provider,
      network,
    });
    const st = await account.status();
    console.log("");
    console.log("Account:");
    console.log(`  group:    ${accountParams.group} (fee ${accountParams.feeBps} bps)`);
    console.log(`  base:     ${account.baseAddress}`);
    console.log(`  reward:   ${account.rewardAddress}`);
    console.log(`  active:   ${st.active}`);
    console.log(`  pool:     ${st.poolId ?? "(none)"}`);
    console.log(`  stake:    ${st.controlledStake} lovelace`);
    console.log(`  rewards:  ${st.withdrawableRewards} lovelace`);
  }
}

async function providerCheck(args: string[]): Promise<void> {
  const flags = parseArgs(args, { usage: USAGE.providerCheck, minPos: 1, maxPos: 1 });
  const stakeAddress = flags.positionals[0]!;
  const env = requireProviderEnv();
  const provider = createProvider(env.provider);

  let block: Awaited<ReturnType<typeof fetchLatestBlock>>;
  let params: Awaited<ReturnType<typeof provider.fetchProtocolParameters>>;
  let costModels: Awaited<ReturnType<typeof provider.fetchCostModels>>;
  let status: Awaited<ReturnType<typeof fetchAccountStatus>>;
  try {
    [block, params, costModels, status] = await Promise.all([
      fetchLatestBlock(provider),
      provider.fetchProtocolParameters(),
      provider.fetchCostModels(),
      fetchAccountStatus(provider, stakeAddress),
    ]);
  } catch (err) {
    throw formatProviderError(err, env.provider);
  }

  console.log(`provider: ${providerKindLabel(env.provider)}`);
  console.log(`network:  ${env.network}`);
  console.log(`latest:   epoch ${block.epoch}, slot ${block.slot}`);
  console.log(
    `params:   epoch=${params.epoch} minFeeA=${params.minFeeA} minFeeB=${params.minFeeB} ` +
      `coinsPerUtxoSize=${params.coinsPerUtxoSize} keyDeposit=${params.keyDeposit} ` +
      `maxTxSize=${params.maxTxSize} priceMem=${params.priceMem} priceStep=${params.priceStep} ` +
      `costModels=${costModels.map((m) => m.length).join("/")}`,
  );
  console.log(`stake:    ${stakeAddress}`);
  console.log(`  active:  ${status.active}`);
  console.log(`  pool:    ${status.poolId ?? "(none)"}`);
  console.log(`  stake:   ${status.controlledStake} lovelace`);
  console.log(`  rewards: ${status.withdrawableRewards} lovelace`);
}

async function listPools(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.pools,
    minPos: 0,
    maxPos: 1,
    valueFlags: ["pools"],
  });
  const group = flags.positionals[0];
  const explicitPoolsRaw = lastFlag(flags, "pools");
  if ((group === undefined && explicitPoolsRaw === undefined) || (group !== undefined && explicitPoolsRaw !== undefined)) {
    throw new Error(USAGE.pools);
  }

  const env = requireProviderEnv();
  const source = createPoolSource(env);
  if (source === null) {
    console.log(
      "Yaci DevKit (Yaci Store) does not expose stake-pool metrics endpoints. " +
        "Configure a Koios or Blockfrost provider to inspect pools.",
    );
    return;
  }

  const provider = createProvider(env.provider);
  let poolIds: string[];
  let heading: string;
  let metrics: Awaited<ReturnType<typeof source.fetchPools>>;
  try {
    if (explicitPoolsRaw !== undefined) {
      poolIds = explicitPoolsRaw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (poolIds.length === 0) {
        throw new Error(`--pools requires at least one pool id\n${USAGE.pools}`);
      }
      heading = `Pools (${poolIds.length} specified via --pools)`;
    } else {
      const deployment = requireDeployment();
      const ref = settingsRefFor(deployment, env.networkId);
      const utxo = await findSettingsUtxo(provider, ref);
      if (utxo === undefined || !utxo.output.plutusData) {
        throw new Error(`Settings UTxO not found at ${ref.address}.`);
      }
      const { state } = decodeSettings(utxo.output.plutusData);
      const groupPools = state.config.groups[group!];
      if (!groupPools || groupPools.length === 0) {
        throw new Error(`Group "${group}" not found or empty in Settings.`);
      }
      poolIds = groupPools;
      heading = `Pools for group "${group}" (${poolIds.length})`;
    }

    metrics = await source.fetchPools(poolIds);
  } catch (err) {
    throw formatProviderError(err, env.provider);
  }
  const thresholds = DEFAULT_OPTIMIZER_THRESHOLDS;
  const rows = metrics
    .map((m) => {
      const noReturn = hasNoRecentBlocks(m, thresholds);
      return {
        metrics: m,
        ineligible: checkPoolEligibility(m, thresholds),
        score: noReturn ? Number.NaN : scorePool(m),
      };
    })
    .sort((a, b) => {
      if ((a.ineligible === null) !== (b.ineligible === null)) {
        return a.ineligible === null ? -1 : 1;
      }
      const sa = Number.isFinite(a.score) ? a.score : -Infinity;
      const sb = Number.isFinite(b.score) ? b.score : -Infinity;
      return sb - sa;
    });

  console.log(`${heading} [${providerKindLabel(env.provider)} / ${env.network}]:`);
  rows.forEach((row, index) => {
    const m = row.metrics;
    const label = m.ticker ? `${m.ticker}${m.name ? ` (${m.name})` : ""}` : "(no ticker)";
    const statusText =
      row.ineligible === null ? "eligible" : `ineligible: ${formatIneligibility(row.ineligible)}`;
    const returnText = Number.isFinite(row.score) ? `${(row.score * 100).toFixed(2)}%` : "—";
    const blocks = m.recent.map((e) => e.blocks).join(",");
    console.log(
      `  ${index + 1}. ${label}  ${m.id}\n` +
        `     status: ${statusText} | return: ${returnText} | ` +
        `sat: ${(m.saturation * 100).toFixed(2)}% | margin: ${(m.margin * 100).toFixed(2)}% | ` +
        `pledge: ${m.pledgeMet ? "met" : "NOT met"} | blocks: [${blocks}]`,
    );
  });

  const savedAccount = loadAccountParams();
  if (savedAccount !== null) {
    if (!hasBundledBlueprint()) {
      console.log("");
      console.log("Saved account found, but no blueprint is bundled; skipping rebalance decision.");
    } else {
      const derived = deriveAccount(savedAccount, env.networkId);
      let accountStatus: Awaited<ReturnType<typeof fetchAccountStatus>>;
      try {
        accountStatus = await fetchAccountStatus(provider, derived.rewardAddress);
      } catch (err) {
        throw formatProviderError(err, env.provider);
      }
      const decision = decideRebalance(metrics, accountStatus.poolId, thresholds);
      console.log("");
      console.log(`Saved account (${derived.rewardAddress}): ${accountStatus.poolId ?? "(not delegated)"}`);
      console.log(`Decision: ${formatDecision(decision)}`);
    }
  }
}

async function settingsInit(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.settingsInit,
    valueFlags: ["delay", "operator", "paused", "groups", "group"],
  });
  const delayRaw = lastFlag(flags, "delay");
  if (delayRaw === undefined) {
    throw new Error(`Missing required flag --delay <ms>\n${USAGE.settingsInit}`);
  }
  const applyDelay = Number(delayRaw);
  if (!Number.isSafeInteger(applyDelay) || applyDelay < 0) {
    throw new Error(
      `Invalid --delay: "${delayRaw}" (expected non-negative integer ms)\n${USAGE.settingsInit}`,
    );
  }

  const env = requireEnv();
  if (env.network === "mainnet" && applyDelay < MAINNET_MIN_APPLY_DELAY_MS) {
    throw new Error(
      `--delay on mainnet must be at least one epoch (${MAINNET_MIN_APPLY_DELAY_MS} ms), got ${applyDelay} ms.`,
    );
  }
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }

  const operatorRaw = lastFlag(flags, "operator");
  const pausedRaw = lastFlag(flags, "paused");
  const groups = parseGroupsPatch(flags, {});
  const config: Partial<VigilConfig> = {
    ...(operatorRaw ? { operator: { kind: "key", hash: operatorRaw } } : {}),
    ...(pausedRaw ? { paused: parseBool(pausedRaw, "paused") } : {}),
    groups,
  };

  const { built, deployment } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
    config,
  });
  const txHash = await signAndSubmit(built);
  // Persist immediately after submission so a confirmation timeout never loses the seed ref.
  saveDeployment(deployment);
  await waitForTx(provider, txHash, address);

  console.log("Vigil Settings launched.");
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${DEPLOYMENT_FILE}`);
}

async function settingsSet(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.settingsSet,
    valueFlags: ["operator", "paused", "groups", "group"],
  });
  const env = requireEnv();
  const deployment = requireDeployment();
  const { settings, provider, wallet } = await createSettingsFromEnv({ env, deployment });
  const address = await wallet.getChangeAddress();

  const state = await settings.read();
  const operatorRaw = lastFlag(flags, "operator");
  const pausedRaw = lastFlag(flags, "paused");
  const nextConfig: VigilConfig = {
    operator: operatorRaw ? { kind: "key", hash: operatorRaw } : state.config.operator,
    paused: pausedRaw !== undefined ? parseBool(pausedRaw, "paused") : state.config.paused,
    groups: parseGroupsPatch(flags, state.config.groups),
  };

  if (configsEqual(state.config, nextConfig) && state.pending === null) {
    console.log("Settings already match target config; nothing to do.");
    return;
  }

  let applyAfter: number;
  if (state.pending && configsEqual(state.pending.config, nextConfig)) {
    applyAfter = state.pending.applyAfter;
    console.log("Matching config is already proposed; applying it.");
  } else {
    const proposal = await settings.propose(nextConfig);
    const proposeTx = await signAndSubmit(proposal.built);
    console.log(`Proposed settings update: ${proposeTx}`);
    await waitForTx(provider, proposeTx, address);
    applyAfter = proposal.applyAfter;
  }

  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply…`);
  await waitUntil(provider, applyAfter);

  const applyTx = await signAndSubmit(await settings.apply());
  await waitForTx(provider, applyTx, address);
  console.log(`Applied settings update: ${applyTx}`);
}

async function openAccount(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.open,
    minPos: 2,
    maxPos: 2,
    valueFlags: ["treasury", "fee-bps"],
  });
  const [group, pool] = flags.positionals as [string, string];

  const env = requireEnv();
  const deployment = requireDeployment();

  const treasury = (lastFlag(flags, "treasury") ?? process.env.VIGIL_TREASURY ?? "").trim();
  if (!treasury) {
    throw new Error(
      "Missing treasury address. Pass --treasury <address> or set VIGIL_TREASURY (see .env.example).",
    );
  }
  const feeArg = lastFlag(flags, "fee-bps");
  const feeBps = feeArg !== undefined ? Number(feeArg) : DEFAULT_FEE_BPS;
  if (!Number.isSafeInteger(feeBps) || feeBps < 0) {
    throw new Error(`Invalid --fee-bps: ${feeArg}`);
  }

  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }

  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("Wallet change address has no payment key hash");
  const settingsRef = settingsRefFor(deployment, env.networkId);

  const params: AccountParams = {
    ownerKeyHash: pubKeyHash,
    settingsPolicy: settingsRef.policyId,
    settingsTokenName: settingsRef.tokenName,
    group,
    feeBps,
    treasury,
  };
  const { account } = await createAccountFromEnv({ env, params, wallet, provider });
  const txHash = await signAndSubmit(await account.open(pool));
  // Persist immediately after submission so a confirmation timeout never loses account params.
  saveAccountParams(params);
  await waitForTx(provider, txHash, address);

  console.log("Account opened.");
  console.log(`  tx:     ${txHash}`);
  console.log(`  script: ${account.scriptHash}`);
  console.log(`  base:   ${account.baseAddress}`);
  console.log(`  reward: ${account.rewardAddress}`);
  console.log(`  saved to ${ACCOUNT_FILE}`);
}

async function deposit(args: string[]): Promise<void> {
  const flags = parseArgs(args, { usage: USAGE.deposit, minPos: 1, maxPos: 1 });
  const lovelaceRaw = flags.positionals[0]!;
  const env = requireEnv();
  const params = requireAccountParams();
  const { account, wallet, provider } = await createAccountFromEnv({ env, params });
  const address = await wallet.getChangeAddress();

  const txHash = await signAndSubmit(await account.deposit(BigInt(lovelaceRaw)));
  await waitForTx(provider, txHash, address);
  console.log(`Deposited ${lovelaceRaw} lovelace to ${account.baseAddress}.`);
  console.log(`  tx: ${txHash}`);
}

async function reclaim(args: string[]): Promise<void> {
  const flags = parseArgs(args, { usage: USAGE.reclaim, minPos: 0, maxPos: 1 });
  const lovelaceRaw = flags.positionals[0];
  const env = requireEnv();
  const params = requireAccountParams();
  const { account, wallet, provider } = await createAccountFromEnv({ env, params });
  const address = await wallet.getChangeAddress();

  const amount = lovelaceRaw !== undefined ? BigInt(lovelaceRaw.trim()) : undefined;
  const txHash = await signAndSubmit(await account.reclaim(amount));
  await waitForTx(provider, txHash, address);
  const desc = amount !== undefined ? `${amount} lovelace` : "all funds";
  console.log(`Reclaimed ${desc} from ${account.baseAddress} to ${address}.`);
  console.log(`  tx: ${txHash}`);
}

async function rebalance(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.rebalance,
    minPos: 1,
    maxPos: 1,
    valueFlags: ["owner", "group", "treasury", "fee-bps"],
  });
  const pool = flags.positionals[0]!;
  const env = requireEnv();
  const deployment = requireDeployment();
  const saved = loadAccountParams();
  const settingsRef = settingsRefFor(deployment, env.networkId);

  const ownerKeyHash = lastFlag(flags, "owner") ?? saved?.ownerKeyHash;
  const group = lastFlag(flags, "group") ?? saved?.group;
  const treasury = lastFlag(flags, "treasury") ?? saved?.treasury;
  const feeBpsRaw = lastFlag(flags, "fee-bps");
  const feeBps = feeBpsRaw !== undefined ? Number(feeBpsRaw) : (saved?.feeBps ?? DEFAULT_FEE_BPS);
  if (!ownerKeyHash || !group || !treasury) {
    throw new Error(
      `Account parameters missing (${ACCOUNT_FILE} not found); pass --owner, --group, and --treasury.`,
    );
  }

  const { account, wallet, provider } = await createAccountFromEnv({
    env,
    params: {
      ownerKeyHash,
      settingsPolicy: settingsRef.policyId,
      settingsTokenName: settingsRef.tokenName,
      group,
      feeBps,
      treasury,
    },
  });
  const address = await wallet.getChangeAddress();

  const txHash = await signAndSubmit(await account.rebalance(pool));
  await waitForTx(provider, txHash, address);
  console.log(`Rebalanced account ${account.rewardAddress} to ${pool}.`);
  console.log(`  tx: ${txHash}`);
}

function parseNumberFlag(
  flags: ParsedFlags,
  name: string,
  fallback: number,
  check: (n: number) => boolean,
  usage: string,
): number {
  const raw = lastFlag(flags, name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !check(n)) {
    throw new Error(`Invalid --${name}: "${raw}"\n${usage}`);
  }
  return n;
}

function loadAccountsFile(path: string): AccountParams[] {
  if (!existsSync(path)) {
    throw new Error(`Accounts file not found: ${path}`);
  }
  const raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
  const list = Array.isArray(raw) ? raw : [raw];
  const accounts: AccountParams[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i] as Partial<AccountParams> | null;
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.ownerKeyHash !== "string" ||
      typeof item.settingsPolicy !== "string" ||
      typeof item.settingsTokenName !== "string" ||
      typeof item.group !== "string" ||
      typeof item.feeBps !== "number" ||
      typeof item.treasury !== "string"
    ) {
      throw new Error(`Invalid account entry at index ${i} in ${path}`);
    }
    accounts.push(item as AccountParams);
  }
  return accounts;
}

/** Group names come from unauthenticated metadata: keep control characters out of the log. */
function printable(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}

function printOperatorReport(report: OperatorPassReport): void {
  if (report.status === "paused") {
    console.log("Operator pass skipped: protocol is paused.");
  } else if (report.status === "wrong_operator") {
    console.log(
      `Operator pass skipped: wallet key ${report.operatorKeyHash} is not the Settings operator ` +
        `(${report.settings.operator.kind}:${report.settings.operator.hash}).`,
    );
  } else {
    let moved = 0;
    let stayed = 0;
    let skipped = 0;
    let errors = 0;
    for (const entry of report.accounts) {
      const id = entry.rewardAddress || entry.params.ownerKeyHash;
      if (entry.error !== undefined) {
        errors++;
        console.log(`${id} [${printable(entry.params.group)}]: ERROR: ${entry.error}`);
        continue;
      }
      if (entry.skipped !== undefined) {
        skipped++;
        console.log(`${id} [${printable(entry.params.group)}]: skipped (${entry.skipped})`);
        continue;
      }
      const decision = entry.decision!;
      const reason = formatDecision(decision);
      const before = entry.poolBefore ?? "none";
      if (decision.action === "move") {
        moved++;
        const suffix = report.dryRun ? " [dry-run]" : ` tx=${entry.txHash}`;
        console.log(`${id} [${printable(entry.params.group)}] (${before}): ${reason}${suffix}`);
      } else {
        stayed++;
        console.log(`${id} [${printable(entry.params.group)}] (${before}): ${reason}`);
      }
    }
    const moveLabel = report.dryRun ? "would move" : "moved";
    const mode = report.dryRun ? " (dry-run)" : "";
    console.log(
      `Summary${mode}: ${report.accounts.length} account(s), ${moved} ${moveLabel}, ` +
        `${stayed} stayed, ${skipped} skipped, ${errors} error(s).`,
    );
  }
}

async function runOperator(args: string[], signal?: AbortSignal): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.operator,
    booleanFlags: ["dry-run"],
    valueFlags: [
      "treasury",
      "min-fee-bps",
      "min-stake",
      "accounts",
      "every",
      "max-saturation",
      "live-epochs",
      "recent-epochs",
      "min-improvement",
      "cooldown-epochs",
    ],
  });
  const dryRun = flags.booleans.has("dry-run");
  const accountsPath = lastFlag(flags, "accounts");
  const everyRaw = lastFlag(flags, "every");
  let everySeconds: number | undefined;
  if (everyRaw !== undefined) {
    everySeconds = Number(everyRaw);
    if (!Number.isFinite(everySeconds) || everySeconds <= 0) {
      throw new Error(`Invalid --every: "${everyRaw}" (expected positive seconds)\n${USAGE.operator}`);
    }
  }

  const minFeeBps = parseNumberFlag(
    flags,
    "min-fee-bps",
    DEFAULT_FEE_BPS,
    (n) => Number.isSafeInteger(n) && n >= 0,
    USAGE.operator,
  );
  const minStakeRaw = lastFlag(flags, "min-stake");
  let minStakeLovelace = DEFAULT_MIN_STAKE_LOVELACE;
  if (minStakeRaw !== undefined) {
    if (!/^\d+$/.test(minStakeRaw.trim())) {
      throw new Error(
        `Invalid --min-stake: "${minStakeRaw}" (expected non-negative lovelace integer)\n${USAGE.operator}`,
      );
    }
    minStakeLovelace = BigInt(minStakeRaw.trim());
  }

  const thresholds: OperatorThresholds = {
    maxSaturation: parseNumberFlag(
      flags,
      "max-saturation",
      DEFAULT_OPERATOR_THRESHOLDS.maxSaturation,
      (n) => n > 0,
      USAGE.operator,
    ),
    liveEpochs: parseNumberFlag(
      flags,
      "live-epochs",
      DEFAULT_OPERATOR_THRESHOLDS.liveEpochs,
      (n) => Number.isSafeInteger(n) && n >= 0,
      USAGE.operator,
    ),
    recentEpochs: parseNumberFlag(
      flags,
      "recent-epochs",
      DEFAULT_OPERATOR_THRESHOLDS.recentEpochs,
      (n) => Number.isSafeInteger(n) && n >= 1,
      USAGE.operator,
    ),
    minImprovement: parseNumberFlag(
      flags,
      "min-improvement",
      DEFAULT_OPERATOR_THRESHOLDS.minImprovement,
      (n) => n >= 0,
      USAGE.operator,
    ),
    cooldownEpochs: parseNumberFlag(
      flags,
      "cooldown-epochs",
      DEFAULT_OPERATOR_THRESHOLDS.cooldownEpochs,
      (n) => Number.isSafeInteger(n) && n >= 0,
      USAGE.operator,
    ),
  };

  const env = requireEnv();
  const treasury = (lastFlag(flags, "treasury") ?? process.env.VIGIL_TREASURY ?? "").trim();
  if (!treasury) {
    throw new Error(
      "Missing treasury address for operator admission. Pass --treasury <address> or set VIGIL_TREASURY (see .env.example).",
    );
  }
  const admission = { treasury, minFeeBps, minStakeLovelace };

  const deployment = requireDeployment();
  const poolSource = createPoolSource(env, { epochs: thresholds.recentEpochs });
  if (poolSource === null) {
    throw new Error(
      "Yaci DevKit (Yaci Store) does not expose stake-pool metrics endpoints. " +
        "Configure a Koios or Blockfrost provider to run the operator.",
    );
  }

  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const settingsRef = settingsRefFor(deployment, env.networkId);
  const metadataSource = createMetadataLabelSource(env.provider);

  const stop = new AbortController();
  const onSignal = () => stop.abort(new Error("Stopped by signal"));
  if (everySeconds !== undefined) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  signal?.addEventListener("abort", onSignal, { once: true });
  if (signal?.aborted) onSignal();

  try {
    while (!stop.signal.aborted) {
      try {
        const [latestBlock, entries] = await Promise.all([
          fetchLatestBlock(provider),
          fetchVigilMetadataEntries(metadataSource),
        ]);
        const accounts =
          accountsPath !== undefined
            ? loadAccountsFile(accountsPath)
            : await discoverAccounts({
                provider,
                source: metadataSource,
                settingsRef,
                networkId: env.networkId,
                entries,
                onStatusError: (rewardAddress, err) => {
                  const msg = formatProviderError(err, env.provider).message;
                  console.error(`[operator] could not read ${rewardAddress.slice(0, 18)}…: ${msg}`);
                },
              });
        const lastMoveEpochs = extractLastMoveEpochs(entries, latestBlock.epoch);

        const report = await runOperatorPass({
          provider,
          wallet,
          network,
          deployment,
          poolSource,
          accounts,
          admission,
          thresholds,
          dryRun,
          currentEpoch: latestBlock.epoch,
          lastMoveEpochs,
          formatError: (err) => formatProviderError(err, env.provider).message,
        });
        printOperatorReport(report);
      } catch (err) {
        const failure = formatProviderError(err, env.provider);
        if (everySeconds === undefined) throw failure;
        // A long-running operator outlives a failed pass (a provider 500, 429 or
        // timeout): report it and try again after the wait.
        console.error(`Operator pass failed: ${failure.message}`);
      }

      if (everySeconds === undefined) break;
      try {
        await wait(everySeconds * 1_000, stop.signal);
      } catch {
        break;
      }
    }
  } finally {
    if (everySeconds !== undefined) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
    signal?.removeEventListener("abort", onSignal);
  }
}

const EPOCH_REWARD_ERROR_PATTERNS = [
  "ConwayIncompleteWithdrawals",
  "WithdrawalsNotInRewards",
  "StakeKeyHasNonZeroAccountBalanceDELEG",
];

function errorChainText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur !== undefined && cur !== null; i++) {
    if (typeof cur === "string") {
      parts.push(cur);
      break;
    }
    if (cur instanceof Error) {
      parts.push(cur.message);
      cur = cur.cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return parts.join(" ");
}

/**
 * Explain epoch-boundary reward-change rejections or confirmation timeouts for
 * `withdraw` / `close`, telling the user that running the command again is safe.
 */
export function formatRewardTxError(
  command: "withdraw" | "close",
  stage: "submit" | "confirm",
  err: unknown,
  txHash?: string,
): Error {
  const text = errorChainText(err);
  const rule = EPOCH_REWARD_ERROR_PATTERNS.find((p) => text.includes(p));
  if (stage === "submit" && rule !== undefined) {
    const what =
      command === "withdraw"
        ? "Withdrawal was rejected because the account's reward balance changed"
        : "Close was rejected because new staking rewards arrived";
    return new Error(
      `${what} (likely across an epoch boundary) between building and submitting ` +
        `(ledger rule ${rule}). ` +
        `Nothing was sent; running \`${command}\` again is safe.`,
      { cause: err },
    );
  }
  if (stage === "confirm" && text.includes("timed out")) {
    const label = command === "withdraw" ? "Withdrawal" : "Close";
    const checkHint =
      command === "withdraw"
        ? "if rewards are still non-zero"
        : "if the account is still active";
    return new Error(
      `${label} tx ${txHash ?? ""} did not confirm in time. ` +
        "If an epoch boundary passed while it was in the mempool, new rewards invalidated " +
        `the transaction and it was dropped; check \`status\` — ${checkHint}, running \`${command}\` again is safe.`,
      { cause: err },
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

async function withdraw(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.withdraw,
    booleanFlags: ["allow-zero"],
  });
  const allowZero = flags.booleans.has("allow-zero");

  const env = requireEnv();
  const params = requireAccountParams();
  const { account, wallet, provider } = await createAccountFromEnv({ env, params });
  const address = await wallet.getChangeAddress();

  const { withdrawableRewards } = await account.status();
  if (withdrawableRewards === 0n && !allowZero) {
    console.log("Nothing withdrawable (0 lovelace). Pass --allow-zero to submit a zero withdrawal.");
    return;
  }

  const built = await account.withdraw();
  const withdrawn = built.parts.reduce(
    (sum, p) => (p.kind === "withdrawal" && p.amount !== undefined ? sum + BigInt(p.amount) : sum),
    0n,
  );
  const calculatedFee = calculateFee(withdrawn, params.feeBps);
  const feeOut = built.outputs.find((o) => o.label === "treasuryFee");
  const feePaid = feeOut ? feeOut.value.lovelace : 0n;

  let txHash: string;
  try {
    txHash = await signAndSubmit(built);
  } catch (err) {
    throw formatRewardTxError("withdraw", "submit", err);
  }
  try {
    await waitForTx(provider, txHash, address);
  } catch (err) {
    throw formatRewardTxError("withdraw", "confirm", err, txHash);
  }

  console.log(`Withdrew ${withdrawn} lovelace for ${account.rewardAddress}.`);
  if (feePaid > calculatedFee) {
    console.log(
      `  fee: ${feePaid} lovelace (raised from ${calculatedFee} lovelace to ledger minimum)`,
    );
  } else {
    console.log(`  fee: ${feePaid} lovelace`);
  }
  console.log(`  tx:  ${txHash}`);
}

async function closeAccount(args: string[]): Promise<void> {
  parseArgs(args, { usage: USAGE.close });
  const env = requireEnv();
  const params = requireAccountParams();
  const { account, wallet, provider } = await createAccountFromEnv({ env, params });
  const address = await wallet.getChangeAddress();

  let txHash: string;
  try {
    txHash = await signAndSubmit(await account.close());
  } catch (err) {
    throw formatRewardTxError("close", "submit", err);
  }
  try {
    await waitForTx(provider, txHash, address);
  } catch (err) {
    throw formatRewardTxError("close", "confirm", err, txHash);
  }
  console.log(`Closed account ${account.rewardAddress}.`);
  console.log(`  tx: ${txHash}`);
  console.log("Your ADA is still at the account address; run `reclaim` to move it to your wallet.");
}

async function devnetSetup(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.devnetSetup,
    valueFlags: ["producers", "out-dir", "seed"],
  });
  const env = requireProviderEnv();
  const outDir = resolve(lastFlag(flags, "out-dir") ?? "../devnet/.run");
  const producersPath = resolve(
    lastFlag(flags, "producers") ?? resolve(outDir, "producers.json"),
  );
  const seed = lastFlag(flags, "seed");
  await runDevnetSetup({ env, producersPath, outDir, seed });
}

async function devnetService(args: string[], signal?: AbortSignal): Promise<void> {
  const flags = parseArgs(args, {
    usage: USAGE.devnetService,
    valueFlags: ["dir", "port", "interval"],
    booleanFlags: ["chain-verified"],
  });
  const env = requireProviderEnv();
  const runDir = resolve(lastFlag(flags, "dir") ?? "../devnet/.run");
  const port = parseNumberFlag(
    flags,
    "port",
    8787,
    (n) => Number.isInteger(n) && n >= 0 && n <= 65535,
    USAGE.devnetService,
  );
  const intervalSec = parseNumberFlag(
    flags,
    "interval",
    15,
    (n) => Number.isInteger(n) && n >= 5,
    USAGE.devnetService,
  );

  const chainVerified = flags.booleans.has("chain-verified");
  const svc = await startDevnetService({ env, runDir, port, intervalSec, chainVerified });

  await new Promise<void>((resolveStop) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      signal?.removeEventListener("abort", shutdown);
      void svc.stop().finally(resolveStop);
    };
    if (signal?.aborted) {
      shutdown();
      return;
    }
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    signal?.addEventListener("abort", shutdown, { once: true });
  });
}

/** Run one CLI command. `options.signal` stops `operator --every`, as SIGINT and SIGTERM do. */
export async function runCli(argv: string[], options?: { signal?: AbortSignal }): Promise<void> {
  const [command, ...args] = argv;
  switch (command) {
    case undefined:
      await printStatus([]);
      break;
    case "status":
      await printStatus(args);
      break;
    case "provider-check":
      await providerCheck(args);
      break;
    case "pools":
      await listPools(args);
      break;
    case "settings-init":
      await settingsInit(args);
      break;
    case "settings-set":
      await settingsSet(args);
      break;
    case "open":
      await openAccount(args);
      break;
    case "deposit":
      await deposit(args);
      break;
    case "reclaim":
      await reclaim(args);
      break;
    case "rebalance":
      await rebalance(args);
      break;
    case "operator":
      await runOperator(args, options?.signal);
      break;
    case "withdraw":
      await withdraw(args);
      break;
    case "close":
      await closeAccount(args);
      break;
    case "devnet-setup":
      await devnetSetup(args);
      break;
    case "devnet-service":
      await devnetService(args, options?.signal);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". ` +
          "Use: provider-check | pools | settings-init | settings-set | open | deposit | reclaim | rebalance | operator | withdraw | close | devnet-setup | devnet-service | status",
      );
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

/** What the CLI prints for a failure. MeshJS turns an internal provider error into the string "{}". */
export function describeCliError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message === "{}"
    ? "The provider returned an empty error. Try again in a few seconds."
    : message;
}

if (isDirectRun) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(describeCliError(err));
    process.exit(1);
  });
}

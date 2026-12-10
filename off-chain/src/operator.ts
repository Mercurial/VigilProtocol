import {
  type BuiltTx,
  deserializeAddress,
  networkConfig,
  type NetworkInput,
  type TxWallet,
} from "@meshsdk/core";

import {
  Account,
  type AccountParams,
  DEFAULT_FEE_BPS,
  deriveAccount,
} from "./account.js";
import {
  extractLastMoveEpochs,
  fetchVigilMetadataEntries,
  type MetadataLabelSource,
} from "./discovery.js";
import { signAndSubmit, waitForTx, type WaitOptions } from "./node.js";
import {
  canonicalPoolId,
  decideRebalance,
  DEFAULT_OPTIMIZER_THRESHOLDS,
  type OptimizerThresholds,
  type PoolMetrics,
  type RebalanceDecision,
} from "./optimizer.js";
import { DEFAULT_RECENT_EPOCHS, type PoolSource } from "./pools.js";
import {
  decodeSettings,
  fetchLatestBlock,
  findSettingsUtxo,
  settingsRefFor,
  type SettingsDeployment,
  type VigilConfig,
  type VigilProvider,
} from "./settings.js";

export type OperatorThresholds = Required<OptimizerThresholds> & {
  /** Number of recent completed epochs to consider per pool (default 5). */
  recentEpochs: number;
};

export const DEFAULT_OPERATOR_THRESHOLDS: OperatorThresholds = {
  ...DEFAULT_OPTIMIZER_THRESHOLDS,
  recentEpochs: DEFAULT_RECENT_EPOCHS,
};

/** Default minimum controlled stake for the operator to serve an account (100 ADA). */
export const DEFAULT_MIN_STAKE_LOVELACE = 100_000_000n;

/**
 * Admission policy enforced by the operator before deciding or submitting a
 * move for an account. Prevents free-riding on operator transaction fees.
 */
export type OperatorAdmission = {
  /** Exact bech32 treasury address the account must pay fees to. */
  treasury: string;
  /** Minimum reward fee rate in basis points (e.g. `DEFAULT_FEE_BPS`). */
  minFeeBps: number;
  /** Minimum on-chain controlled stake in lovelace (e.g. `DEFAULT_MIN_STAKE_LOVELACE`). */
  minStakeLovelace: bigint;
};

export const DEFAULT_OPERATOR_MIN_FEE_BPS = DEFAULT_FEE_BPS;

export type OperatorWallet = TxWallet & {
  getChangeAddress(): Promise<string>;
};

export type OperatorPassInput = {
  provider: VigilProvider;
  wallet: OperatorWallet;
  network: NetworkInput;
  deployment: SettingsDeployment;
  poolSource: PoolSource;
  accounts: readonly AccountParams[];
  /** Admission rule: accounts outside it are skipped without error or transaction. */
  admission: OperatorAdmission;
  thresholds?: Partial<OperatorThresholds>;
  dryRun?: boolean;
  /** Current chain epoch (when omitted, read once via `fetchLatestBlock(provider)`). */
  currentEpoch?: number;
  /** Map of `accountScriptHash -> last rebalance epoch` used to enforce `cooldownEpochs`. */
  lastMoveEpochs?: ReadonlyMap<string, number>;
  /** Metadata source used to read `lastMoveEpochs` when `lastMoveEpochs` is not supplied. */
  metadataSource?: MetadataLabelSource;
  /** Optional decision function override (defaults to `decideRebalance`). */
  decide?: typeof decideRebalance;
  /** Optional error formatter for per-group / per-account failures. */
  formatError?: (err: unknown) => string;
  /** Optional submit override (defaults to `signAndSubmit`). */
  submit?: (built: BuiltTx) => Promise<string>;
  /** Optional confirmation waiter override (defaults to `waitForTx`). */
  waitForConfirmation?: (txHash: string, operatorAddress: string) => Promise<void>;
  /** Confirmation timeout in ms when using the default `waitForTx` waiter. */
  confirmTimeoutMs?: number;
  /** Options forwarded to the default `waitForTx` waiter. */
  waitOptions?: WaitOptions;
  /** Optional compiled `account` validator CBOR hex override. */
  compiledCode?: string;
};

export type OperatorAccountReport = {
  params: AccountParams;
  scriptHash: string;
  rewardAddress: string;
  poolBefore: string | null;
  decision: RebalanceDecision | null;
  txHash: string | null;
  skipped?: string;
  error?: string;
};

export type OperatorPassReport = {
  status: "ok" | "paused" | "wrong_operator";
  dryRun: boolean;
  settings: VigilConfig;
  operatorKeyHash: string;
  accounts: OperatorAccountReport[];
};

function checkAdmission(
  params: AccountParams,
  controlledStake: bigint,
  admission: OperatorAdmission,
): string | null {
  if (params.treasury.trim().toLowerCase() !== admission.treasury.trim().toLowerCase()) {
    return "other treasury";
  }
  if (params.feeBps < admission.minFeeBps) {
    return "fee below minimum";
  }
  if (controlledStake < admission.minStakeLovelace) {
    return "stake below minimum";
  }
  return null;
}

/**
 * Run one operator pass across `accounts`:
 * 1. Read Settings once; stop early if paused or if `wallet` is not the active operator.
 * 2. Fetch pool metrics once per distinct group.
 * 3. For each account, read on-chain status, apply the admission rule, ask
 *    `decideRebalance`, and (when moving and not a dry run) submit and confirm
 *    the re-delegation with label `84445` reason metadata before continuing.
 *    One account failing never stops the remaining accounts.
 */
export async function runOperatorPass(input: OperatorPassInput): Promise<OperatorPassReport> {
  if (!input.admission.treasury.trim()) {
    throw new Error("Operator admission requires a treasury address");
  }
  const dryRun = input.dryRun ?? false;
  const networkId: 0 | 1 = networkConfig(input.network).networkId === 1 ? 1 : 0;

  const operatorAddress = await input.wallet.getChangeAddress();
  const operatorKeyHash = deserializeAddress(operatorAddress).pubKeyHash;
  if (!operatorKeyHash) {
    throw new Error("Operator wallet change address has no payment key hash");
  }

  const settingsRef = settingsRefFor(input.deployment, networkId);
  const settingsUtxo = await findSettingsUtxo(input.provider, settingsRef);
  if (settingsUtxo === undefined || !settingsUtxo.output.plutusData) {
    throw new Error(`Settings UTxO not found at ${settingsRef.address}.`);
  }
  const { state } = decodeSettings(settingsUtxo.output.plutusData);

  if (state.config.paused) {
    return {
      status: "paused",
      dryRun,
      settings: state.config,
      operatorKeyHash,
      accounts: [],
    };
  }
  if (
    state.config.operator.kind !== "key" ||
    state.config.operator.hash.toLowerCase() !== operatorKeyHash.toLowerCase()
  ) {
    return {
      status: "wrong_operator",
      dryRun,
      settings: state.config,
      operatorKeyHash,
      accounts: [],
    };
  }

  const thresholds: OperatorThresholds = {
    ...DEFAULT_OPERATOR_THRESHOLDS,
    ...input.thresholds,
  };
  const errMsg = input.formatError ?? ((err: unknown) => (err instanceof Error ? err.message : String(err)));

  const currentEpoch =
    input.currentEpoch ?? (await fetchLatestBlock(input.provider)).epoch;

  let lastMoveEpochs: ReadonlyMap<string, number>;
  if (input.lastMoveEpochs !== undefined) {
    lastMoveEpochs = input.lastMoveEpochs;
  } else if (input.metadataSource !== undefined) {
    const entries = await fetchVigilMetadataEntries(input.metadataSource);
    lastMoveEpochs = extractLastMoveEpochs(entries, currentEpoch);
  } else {
    lastMoveEpochs = new Map();
  }

  const metricsByGroup = new Map<string, PoolMetrics[]>();
  const groupErrors = new Map<string, string>();
  for (const group of new Set(input.accounts.map((a) => a.group))) {
    // `group` comes from account parameters, which discovery reads from metadata.
    const poolIds = Object.hasOwn(state.config.groups, group)
      ? state.config.groups[group]
      : undefined;
    if (!poolIds || poolIds.length === 0) {
      metricsByGroup.set(group, []);
      continue;
    }
    try {
      const fetched = await input.poolSource.fetchPools(poolIds);
      metricsByGroup.set(
        group,
        fetched.map((p) => ({ ...p, recent: p.recent.slice(0, thresholds.recentEpochs) })),
      );
    } catch (err) {
      groupErrors.set(group, errMsg(err));
    }
  }

  const decideFn = input.decide ?? decideRebalance;
  const submitFn = input.submit ?? signAndSubmit;
  const confirmFn =
    input.waitForConfirmation ??
    ((txHash: string, addr: string) =>
      waitForTx(input.provider, txHash, addr, input.confirmTimeoutMs, input.waitOptions));

  const reports: OperatorAccountReport[] = [];
  for (const params of input.accounts) {
    let derived: ReturnType<typeof deriveAccount>;
    try {
      derived = deriveAccount(params, networkId, input.compiledCode);
    } catch (err) {
      reports.push({
        params,
        scriptHash: "",
        rewardAddress: "",
        poolBefore: null,
        decision: null,
        txHash: null,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const groupErr = groupErrors.get(params.group);
    if (groupErr !== undefined) {
      reports.push({
        params,
        scriptHash: derived.scriptHash,
        rewardAddress: derived.rewardAddress,
        poolBefore: null,
        decision: null,
        txHash: null,
        error: `Failed to fetch pools for group "${params.group}": ${groupErr}`,
      });
      continue;
    }

    let poolBefore: string | null = null;
    let decision: RebalanceDecision | null = null;
    let txHash: string | null = null;
    try {
      const account = new Account({
        params,
        provider: input.provider,
        network: input.network,
        wallet: input.wallet,
        compiledCode: input.compiledCode,
      });
      const status = await account.status();
      poolBefore = status.poolId;
      if (!status.active) {
        reports.push({
          params,
          scriptHash: account.scriptHash,
          rewardAddress: account.rewardAddress,
          poolBefore: null,
          decision: null,
          txHash: null,
          error: "Account is not registered on chain",
        });
        continue;
      }

      const skipReason = checkAdmission(params, status.controlledStake, input.admission);
      if (skipReason !== null) {
        reports.push({
          params,
          scriptHash: account.scriptHash,
          rewardAddress: account.rewardAddress,
          poolBefore,
          decision: null,
          txHash: null,
          skipped: skipReason,
        });
        continue;
      }

      const groupMetrics = metricsByGroup.get(params.group) ?? [];
      const lastMoveEpoch = lastMoveEpochs.get(account.scriptHash) ?? null;
      decision = decideFn(groupMetrics, status.poolId, thresholds, {
        currentEpoch,
        lastMoveEpoch,
      });

      if (decision.action === "move") {
        if (
          status.poolId !== null &&
          canonicalPoolId(decision.poolId) === canonicalPoolId(status.poolId)
        ) {
          throw new Error(
            `Refusing to move account ${account.rewardAddress} to its current pool (${canonicalPoolId(decision.poolId)})`,
          );
        }
        if (!dryRun) {
          // One transaction per account for now; batching multiple accounts into
          // a single transaction is the next step.
          const built = await account.rebalance(decision.poolId, input.wallet, {
            fromPool: status.poolId,
            reason: decision.reason,
            epoch: currentEpoch,
          });
          txHash = await submitFn(built);
          await confirmFn(txHash, operatorAddress);
        }
      }

      reports.push({
        params,
        scriptHash: account.scriptHash,
        rewardAddress: account.rewardAddress,
        poolBefore,
        decision,
        txHash,
      });
    } catch (err) {
      reports.push({
        params,
        scriptHash: derived.scriptHash,
        rewardAddress: derived.rewardAddress,
        poolBefore,
        decision,
        txHash,
        error: errMsg(err),
      });
    }
  }

  return {
    status: "ok",
    dryRun,
    settings: state.config,
    operatorKeyHash,
    accounts: reports,
  };
}

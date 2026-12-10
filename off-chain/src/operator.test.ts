import {
  type AccountInfo,
  type BuiltTx,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  deserializeAddress,
  MeshWallet,
  OfflineFetcher,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
  serializePoolId,
  type UTxO,
} from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it, vi } from "vitest";

import { type AccountParams, DEFAULT_FEE_BPS, deriveAccount, hasBundledBlueprint } from "./account.js";
import { decodeVigilMetadata, VIGIL_METADATA_LABEL } from "./metadata.js";
import {
  DEFAULT_MIN_STAKE_LOVELACE,
  type OperatorAdmission,
  runOperatorPass,
} from "./operator.js";
import type { PoolEpochMetrics, PoolMetrics } from "./optimizer.js";
import type { PoolSource } from "./pools.js";
import {
  type SettingsDeployment,
  settingsRefFor,
  type VigilConfig,
  type VigilProvider,
  vigilSettingsData,
} from "./settings.js";

const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: { txHash: "11".repeat(32), outputIndex: 0 },
  authKeyHash: "99".repeat(28),
  applyDelay: 0,
};

const POOL_A_HASH = "aa".repeat(28);
const POOL_B_HASH = "bb".repeat(28);
const POOL_C_HASH = "cc".repeat(28);
const POOL_A = serializePoolId(POOL_A_HASH);
const POOL_B = serializePoolId(POOL_B_HASH);
const POOL_C = serializePoolId(POOL_C_HASH);

const TREASURY = serializeAddressObj(pubKeyAddress("44".repeat(28), "45".repeat(28), false), 0);
const OTHER_TREASURY = serializeAddressObj(
  pubKeyAddress("46".repeat(28), "47".repeat(28), false),
  0,
);
const ADMISSION: OperatorAdmission = {
  treasury: TREASURY,
  minFeeBps: DEFAULT_FEE_BPS,
  minStakeLovelace: DEFAULT_MIN_STAKE_LOVELACE,
};

function recent(ret: number, count = 5): PoolEpochMetrics[] {
  return Array.from({ length: count }, (_, i) => ({
    epoch: 328 - i,
    blocks: 10,
    delegatorReturn: ret,
  }));
}

function makePool(overrides: Partial<PoolMetrics> & { id: string }): PoolMetrics {
  return {
    ticker: overrides.id.slice(-4).toUpperCase(),
    name: `Pool ${overrides.id.slice(-4)}`,
    retired: false,
    retiringEpoch: null,
    saturation: 0.4,
    margin: 0.02,
    fixedCost: 170_000_000n,
    pledge: 100_000_000_000n,
    pledgeMet: true,
    recent: recent(0.03),
    ...overrides,
  };
}

async function freshWallet(provider: VigilProvider) {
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
  const pkh = deserializeAddress(address).pubKeyHash;
  return { wallet, address, pkh };
}

type AccountStatusEntry =
  | { kind: "info"; info: AccountInfo }
  | { kind: "error"; error: Error };

async function setupEnv(options: {
  paused?: boolean;
  wrongOperator?: boolean;
  groups?: Record<string, string[]>;
  accountStatuses?: Map<string, AccountStatusEntry>;
}) {
  const fetcher = new OfflineFetcher("preview");
  fetcher.addProtocolParameters(DEFAULT_PROTOCOL_PARAMETERS);

  const statuses = options.accountStatuses ?? new Map<string, AccountStatusEntry>();
  const submittedCbors: string[] = [];

  const provider: VigilProvider = Object.assign(fetcher, {
    fetchCostModels: async () => [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
    fetchLatestBlock: async () => ({
      time: 1700000000,
      height: 100,
      hash: "00".repeat(32),
      slot: "1000",
      epoch: 330,
      epochSlot: "100",
      slotLeader: "",
      size: 0,
      txCount: 0,
      output: "0",
      fees: "0",
      previousBlock: "",
      nextBlock: "",
      confirmations: 0,
      operationalCertificate: "",
      VRFKey: "",
    }),
    get: async (path: string) => {
      if (path.startsWith("accounts/")) {
        const addr = path.slice("accounts/".length);
        const entry = statuses.get(addr);
        if (!entry) {
          return {
            active: false,
            pool_id: null,
            controlled_amount: "0",
            withdrawable_amount: "0",
          };
        }
        if (entry.kind === "error") throw entry.error;
        return {
          active: entry.info.active,
          pool_id: entry.info.poolId || null,
          controlled_amount: entry.info.balance,
          withdrawable_amount: entry.info.rewards,
        };
      }
      throw new Error(`Unexpected provider.get(${path})`);
    },
    fetchAccountInfo: async (address: string): Promise<AccountInfo> => {
      const entry = statuses.get(address);
      if (!entry) {
        return {
          poolId: "",
          active: false,
          balance: "0",
          rewards: "0",
          withdrawals: "0",
        };
      }
      if (entry.kind === "error") throw entry.error;
      return entry.info;
    },
    submitTx: async (tx: string): Promise<string> => {
      submittedCbors.push(tx);
      return "fe".repeat(32);
    },
  });

  const operator = await freshWallet(provider);
  const other = await freshWallet(provider);
  const settingsRef = settingsRefFor(DEPLOYMENT, 0);

  const config: VigilConfig = {
    operator: { kind: "key", hash: options.wrongOperator ? other.pkh : operator.pkh },
    paused: options.paused ?? false,
    groups: options.groups ?? { core: [POOL_A_HASH, POOL_B_HASH] },
  };
  const datumHex = serializeData(
    settingsDatumToData({
      current: vigilSettingsData(config),
      next: null,
      nextApply: null,
    }),
    "Mesh",
  );

  const settingsUtxo: UTxO = {
    input: { txHash: "22".repeat(32), outputIndex: 0 },
    output: {
      address: settingsRef.address,
      amount: [
        { unit: "lovelace", quantity: "5000000" },
        { unit: settingsRef.policyId + settingsRef.tokenName, quantity: "1" },
      ],
      plutusData: datumHex,
    },
  };
  const operatorUtxos: UTxO[] = [
    {
      input: { txHash: "33".repeat(32), outputIndex: 0 },
      output: { address: operator.address, amount: [{ unit: "lovelace", quantity: "10000000" }] },
    },
    {
      input: { txHash: "33".repeat(32), outputIndex: 1 },
      output: { address: operator.address, amount: [{ unit: "lovelace", quantity: "5000000" }] },
    },
  ];
  fetcher.addUTxOs([settingsUtxo, ...operatorUtxos]);

  const makeAccount = (
    ownerHexByte: string,
    group = "core",
    overrides?: Partial<Pick<AccountParams, "feeBps" | "treasury">>,
  ): AccountParams => ({
    ownerKeyHash: ownerHexByte.repeat(28),
    settingsPolicy: settingsRef.policyId,
    settingsTokenName: settingsRef.tokenName,
    group,
    feeBps: overrides?.feeBps ?? DEFAULT_FEE_BPS,
    treasury: overrides?.treasury ?? TREASURY,
  });

  const setActivePool = (params: AccountParams, poolId: string, balance = "10000000000") => {
    const derived = deriveAccount(params, 0);
    statuses.set(derived.rewardAddress, {
      kind: "info",
      info: {
        poolId,
        active: true,
        balance,
        rewards: "0",
        withdrawals: "0",
      },
    });
    return derived;
  };

  return {
    provider,
    operator,
    settingsRef,
    config,
    statuses,
    submittedCbors,
    makeAccount,
    setActivePool,
  };
}

function meshMetadataToJs(node: unknown): unknown {
  const n = node as { type: string; value: unknown };
  switch (n.type) {
    case "STRING":
      return n.value;
    case "BYTES":
      return new Uint8Array(n.value as number[]);
    case "INT":
      return Number(n.value);
    case "LIST":
      return (n.value as unknown[]).map(meshMetadataToJs);
    case "MAP": {
      const out: Record<string, unknown> = {};
      for (const [k, v] of n.value as Array<[unknown, unknown]>) {
        out[String(meshMetadataToJs(k))] = meshMetadataToJs(v);
      }
      return out;
    }
    default:
      throw new Error(`Unexpected metadata AST node: ${n.type}`);
  }
}

describe.runIf(hasBundledBlueprint())("runOperatorPass (offline with fakes)", () => {
  it("submits a move with the target pool and decoded label 84445 reason metadata", async () => {
    const env = await setupEnv({});
    const acc = env.makeAccount("51");
    const derived = env.setActivePool(acc, POOL_A);

    const poolSource: PoolSource = {
      fetchPools: vi.fn(async () => [
        makePool({ id: POOL_A, retiringEpoch: 335 }),
        makePool({ id: POOL_B, recent: recent(0.032) }),
      ]),
    };

    const builtTxs: BuiltTx[] = [];
    const confirmed: string[] = [];
    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      submit: async (built) => {
        builtTxs.push(built);
        await built.sign();
        return built.txHash;
      },
      waitForConfirmation: async (txHash) => {
        confirmed.push(txHash);
      },
    });

    expect(report.status).toBe("ok");
    expect(report.accounts).toHaveLength(1);
    const entry = report.accounts[0]!;
    expect(entry.error).toBeUndefined();
    expect(entry.poolBefore).toBe(POOL_A);
    expect(entry.decision).toEqual({
      action: "move",
      poolId: POOL_B,
      reason: { code: "retiring", retiringEpoch: 335 },
    });
    expect(entry.txHash).toBe(builtTxs[0]!.txHash);
    expect(confirmed).toEqual([builtTxs[0]!.txHash]);

    expect(builtTxs).toHaveLength(1);
    const parts = builtTxs[0]!.parts;
    const delegationPart = parts.find(
      (p) => p.kind === "certificate" && p.certificate.type === "STAKE_DELEGATION",
    );
    expect(delegationPart).toBeDefined();
    if (
      delegationPart?.kind === "certificate" &&
      delegationPart.certificate.type === "STAKE_DELEGATION"
    ) {
      expect(delegationPart.certificate.value.pool_keyhash).toBe(POOL_B_HASH);
      expect(delegationPart.certificate.value.stake_credential).toEqual({
        type: "SCRIPT",
        value: derived.scriptHash,
      });
    }

    const metaPart = parts.find(
      (p) => p.kind === "metadata" && p.metadataLabel === String(VIGIL_METADATA_LABEL),
    );
    expect(metaPart).toBeDefined();
    if (metaPart?.kind === "metadata") {
      expect(decodeVigilMetadata(meshMetadataToJs(metaPart.value))).toEqual({
        version: 1,
        type: "rebalance",
        accountHash: derived.scriptHash,
        fromPool: POOL_A,
        toPool: POOL_B,
        reason: { code: "retiring", retiringEpoch: 335 },
        epoch: 330,
      });
    }
  });

  it("submits nothing when an account stays on a healthy pool", async () => {
    const env = await setupEnv({});
    const acc = env.makeAccount("52");
    env.setActivePool(acc, POOL_A);

    const poolSource: PoolSource = {
      fetchPools: vi.fn(async () => [
        makePool({ id: POOL_A, recent: recent(0.031) }),
        makePool({ id: POOL_B, recent: recent(0.032) }),
      ]),
    };
    const submit = vi.fn();

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      submit,
    });

    expect(report.status).toBe("ok");
    expect(submit).not.toHaveBeenCalled();
    expect(report.accounts[0]!.decision?.action).toBe("stay");
    expect(report.accounts[0]!.decision?.reason.code).toBe("healthy");
    expect(report.accounts[0]!.txHash).toBeNull();
  });

  it("treats a group named like an Object.prototype member as a group with no pools", async () => {
    const env = await setupEnv({});
    const acc = env.makeAccount("5a", "constructor");
    env.setActivePool(acc, POOL_A);
    const poolSource: PoolSource = { fetchPools: vi.fn(async () => []) };
    const submit = vi.fn();

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      submit,
    });

    expect(poolSource.fetchPools).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(report.accounts[0]!.error).toBeUndefined();
    expect(report.accounts[0]!.decision?.action).toBe("stay");
  });

  it("reports paused and does nothing when protocol is paused", async () => {
    const env = await setupEnv({ paused: true });
    const acc = env.makeAccount("53");
    env.setActivePool(acc, POOL_A);

    const poolSource: PoolSource = { fetchPools: vi.fn() };
    const submit = vi.fn();

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      submit,
    });

    expect(report.status).toBe("paused");
    expect(report.accounts).toEqual([]);
    expect(poolSource.fetchPools).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("reports wrong_operator and does nothing when wallet is not the Settings operator", async () => {
    const env = await setupEnv({ wrongOperator: true });
    const acc = env.makeAccount("54");
    env.setActivePool(acc, POOL_A);

    const poolSource: PoolSource = { fetchPools: vi.fn() };
    const submit = vi.fn();

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      submit,
    });

    expect(report.status).toBe("wrong_operator");
    expect(report.accounts).toEqual([]);
    expect(poolSource.fetchPools).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("continues processing remaining accounts when one account throws", async () => {
    const env = await setupEnv({});
    const badAcc = env.makeAccount("55");
    const goodAcc = env.makeAccount("56");
    const badDerived = deriveAccount(badAcc, 0);
    env.statuses.set(badDerived.rewardAddress, {
      kind: "error",
      error: new Error("indexer transient failure"),
    });
    env.setActivePool(goodAcc, POOL_A);

    const poolSource: PoolSource = {
      fetchPools: vi.fn(async () => [
        makePool({ id: POOL_A, saturation: 0.95 }),
        makePool({ id: POOL_B, saturation: 0.4 }),
      ]),
    };

    const submit = vi.fn(async (built: BuiltTx) => built.txHash);
    const confirm = vi.fn(async () => {});

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [badAcc, goodAcc],
      admission: ADMISSION,
      submit,
      waitForConfirmation: confirm,
    });

    expect(report.status).toBe("ok");
    expect(report.accounts).toHaveLength(2);
    expect(report.accounts[0]!.error).toContain("indexer transient failure");
    expect(report.accounts[0]!.txHash).toBeNull();
    expect(report.accounts[1]!.error).toBeUndefined();
    expect(report.accounts[1]!.decision?.action).toBe("move");
    expect(report.accounts[1]!.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("submits nothing in dry-run mode while still reporting the move decision", async () => {
    const env = await setupEnv({});
    const acc = env.makeAccount("57");
    env.setActivePool(acc, POOL_A);

    const poolSource: PoolSource = {
      fetchPools: vi.fn(async () => [
        makePool({ id: POOL_A, pledgeMet: false }),
        makePool({ id: POOL_B }),
      ]),
    };
    const submit = vi.fn();

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      dryRun: true,
      submit,
    });

    expect(report.status).toBe("ok");
    expect(report.dryRun).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(report.accounts[0]!.decision).toEqual({
      action: "move",
      poolId: POOL_B,
      reason: { code: "pledge_not_met", pledge: 100_000_000_000n },
    });
    expect(report.accounts[0]!.txHash).toBeNull();
  });

  it("fetches pool metrics once per distinct group across multiple accounts", async () => {
    const env = await setupEnv({
      groups: {
        core: [POOL_A_HASH, POOL_B_HASH],
        growth: [POOL_C_HASH],
      },
    });
    const core1 = env.makeAccount("61", "core");
    const core2 = env.makeAccount("62", "core");
    const growth1 = env.makeAccount("63", "growth");
    env.setActivePool(core1, POOL_A);
    env.setActivePool(core2, POOL_B);
    env.setActivePool(growth1, POOL_C);

    const fetchPools = vi.fn(async (poolIds: string[]) => {
      if (poolIds.includes(POOL_A_HASH)) {
        return [makePool({ id: POOL_A }), makePool({ id: POOL_B })];
      }
      return [makePool({ id: POOL_C })];
    });

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource: { fetchPools },
      accounts: [core1, core2, growth1],
      admission: ADMISSION,
      dryRun: true,
    });

    expect(report.status).toBe("ok");
    expect(report.accounts).toHaveLength(3);
    expect(fetchPools).toHaveBeenCalledTimes(2);
    expect(fetchPools).toHaveBeenNthCalledWith(1, [POOL_A_HASH, POOL_B_HASH]);
    expect(fetchPools).toHaveBeenNthCalledWith(2, [POOL_C_HASH]);
  });

  it("handles hex currentPoolId against bech32 metrics and refuses any move targeting the current pool", async () => {
    const env = await setupEnv({});
    const acc = env.makeAccount("64");
    env.setActivePool(acc, POOL_A_HASH); // hex id while metrics carry bech32

    const poolSource: PoolSource = {
      fetchPools: vi.fn(async () => [
        makePool({ id: POOL_A, recent: recent(0.03) }),
        makePool({ id: POOL_B, recent: recent(0.03) }),
      ]),
    };
    const submit = vi.fn();

    const stayReport = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      submit,
    });
    expect(stayReport.accounts[0]!.error).toBeUndefined();
    expect(stayReport.accounts[0]!.decision?.action).toBe("stay");
    expect(submit).not.toHaveBeenCalled();

    // Even if a custom decider proposes moving to the same pool (in hex vs bech32), operator refuses.
    const refusedReport = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [acc],
      admission: ADMISSION,
      decide: () => ({ action: "move", poolId: POOL_A, reason: { code: "better_return", currentReturn: 0.03, bestReturn: 0.04 } }),
      submit,
    });
    expect(refusedReport.accounts[0]!.error).toMatch(/Refusing to move account .* to its current pool/);
    expect(refusedReport.accounts[0]!.txHash).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("enforces cooldownEpochs for better_return moves while moving immediately on hard reasons", async () => {
    const env = await setupEnv({});
    const softAcc = env.makeAccount("65");
    const hardAcc = env.makeAccount("66");
    const softDerived = env.setActivePool(softAcc, POOL_A);
    const hardDerived = env.setActivePool(hardAcc, POOL_A);

    const submit = vi.fn(async (built: BuiltTx) => built.txHash);
    const confirm = vi.fn(async () => {});

    // Account moved at epoch 329, now epoch 330 (< cooldownEpochs 3): better_return stays in cooldown.
    const softSource: PoolSource = {
      fetchPools: async () => [
        makePool({ id: POOL_A, recent: recent(0.03) }),
        makePool({ id: POOL_B, recent: recent(0.04) }),
      ],
    };
    const cooledDown = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource: softSource,
      accounts: [softAcc],
      admission: ADMISSION,
      currentEpoch: 330,
      lastMoveEpochs: new Map([[softDerived.scriptHash, 329]]),
      submit,
      waitForConfirmation: confirm,
    });
    expect(cooledDown.accounts[0]!.decision?.action).toBe("stay");
    expect(cooledDown.accounts[0]!.decision?.reason.code).toBe("cooldown");
    expect(submit).not.toHaveBeenCalled();

    // Hard reason (retiring) at epoch 330 when last move was ALSO epoch 330: moves immediately.
    const hardSource: PoolSource = {
      fetchPools: async () => [
        makePool({ id: POOL_A, retiringEpoch: 333 }),
        makePool({ id: POOL_B }),
      ],
    };
    const hardMove = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource: hardSource,
      accounts: [hardAcc],
      admission: ADMISSION,
      currentEpoch: 330,
      lastMoveEpochs: new Map([[hardDerived.scriptHash, 330]]),
      submit,
      waitForConfirmation: confirm,
    });
    expect(hardMove.accounts[0]!.error).toBeUndefined();
    expect(hardMove.accounts[0]!.decision?.action).toBe("move");
    expect(hardMove.accounts[0]!.decision?.reason.code).toBe("retiring");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("refuses to run without a treasury to admit accounts against", async () => {
    const env = await setupEnv({});
    await expect(
      runOperatorPass({
        provider: env.provider,
        wallet: env.operator.wallet,
        network: "preview",
        deployment: DEPLOYMENT,
        poolSource: { fetchPools: vi.fn(async () => []) },
        accounts: [],
        admission: { ...ADMISSION, treasury: " " },
      }),
    ).rejects.toThrow(/treasury/);
  });

  it("enforces admission: skips other treasury, low fee, and low stake while serving matching accounts", async () => {
    const env = await setupEnv({});
    const otherTreasuryAcc = env.makeAccount("71", "core", { treasury: OTHER_TREASURY });
    const lowFeeAcc = env.makeAccount("72", "core", { feeBps: DEFAULT_FEE_BPS - 1 });
    const lowStakeAcc = env.makeAccount("73", "core");
    const matchingAcc = env.makeAccount("74", "core");

    env.setActivePool(otherTreasuryAcc, POOL_A, "500000000");
    env.setActivePool(lowFeeAcc, POOL_A, "500000000");
    env.setActivePool(lowStakeAcc, POOL_A, (DEFAULT_MIN_STAKE_LOVELACE - 1n).toString());
    env.setActivePool(matchingAcc, POOL_A, DEFAULT_MIN_STAKE_LOVELACE.toString());

    const poolSource: PoolSource = {
      fetchPools: vi.fn(async () => [
        makePool({ id: POOL_A, retiringEpoch: 335 }),
        makePool({ id: POOL_B, recent: recent(0.032) }),
      ]),
    };
    const decide = vi.fn(
      () =>
        ({
          action: "move",
          poolId: POOL_B,
          reason: { code: "retiring", retiringEpoch: 335 },
        }) as const,
    );
    const submit = vi.fn(async (built: BuiltTx) => built.txHash);
    const confirm = vi.fn(async () => {});

    const report = await runOperatorPass({
      provider: env.provider,
      wallet: env.operator.wallet,
      network: "preview",
      deployment: DEPLOYMENT,
      poolSource,
      accounts: [otherTreasuryAcc, lowFeeAcc, lowStakeAcc, matchingAcc],
      admission: ADMISSION,
      decide,
      submit,
      waitForConfirmation: confirm,
    });

    expect(report.status).toBe("ok");
    expect(report.accounts).toHaveLength(4);

    const [rTreasury, rFee, rStake, rMatch] = report.accounts;
    expect(rTreasury).toMatchObject({
      skipped: "other treasury",
      decision: null,
      txHash: null,
    });
    expect(rTreasury!.error).toBeUndefined();

    expect(rFee).toMatchObject({
      skipped: "fee below minimum",
      decision: null,
      txHash: null,
    });
    expect(rFee!.error).toBeUndefined();

    expect(rStake).toMatchObject({
      skipped: "stake below minimum",
      decision: null,
      txHash: null,
    });
    expect(rStake!.error).toBeUndefined();

    expect(rMatch!.skipped).toBeUndefined();
    expect(rMatch!.error).toBeUndefined();
    expect(rMatch!.decision?.action).toBe("move");
    expect(rMatch!.txHash).toMatch(/^[0-9a-f]{64}$/);

    // Only the matching account was evaluated and submitted.
    expect(decide).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

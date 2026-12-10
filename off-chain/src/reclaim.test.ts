import {
  type BuiltTx,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  deserializeAddress,
  MeshWallet,
  OfflineFetcher,
  pubKeyAddress,
  requiredSigners,
  serializeAddressObj,
  type UTxO,
} from "@meshsdk/core";
import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { Account, DEFAULT_FEE_BPS, hasBundledBlueprint } from "./account.js";
import type { VigilProvider } from "./settings.js";

const SETTINGS_POLICY = "88".repeat(28);
const TREASURY_TESTNET = serializeAddressObj(
  pubKeyAddress("44".repeat(28), "45".repeat(28), false),
  0,
);

function makeUtxo(txHash: string, outputIndex: number, address: string, lovelace: bigint): UTxO {
  return {
    input: { txHash, outputIndex },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
    },
  };
}

async function setupOffline(options: {
  baseUtxos: bigint[];
  walletUtxos?: bigint[];
}) {
  const fetcher = new OfflineFetcher("preview");
  fetcher.addProtocolParameters(DEFAULT_PROTOCOL_PARAMETERS);
  const provider: VigilProvider = Object.assign(fetcher, {
    fetchCostModels: async () => [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
    submitTx: async (): Promise<string> => {
      throw new Error("offline test does not submit");
    },
  });

  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const ownerAddress = await wallet.getChangeAddress();
  const ownerKeyHash = deserializeAddress(ownerAddress).pubKeyHash;

  const account = new Account({
    params: {
      ownerKeyHash,
      settingsPolicy: SETTINGS_POLICY,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      group: "core",
      feeBps: DEFAULT_FEE_BPS,
      treasury: TREASURY_TESTNET,
    },
    provider,
    network: "preview",
    wallet,
  });

  const utxos: UTxO[] = [
    ...options.baseUtxos.map((lovelace, i) =>
      makeUtxo("aa".repeat(32), i, account.baseAddress, lovelace),
    ),
    ...(options.walletUtxos ?? []).map((lovelace, i) =>
      makeUtxo("bb".repeat(32), i, ownerAddress, lovelace),
    ),
  ];
  if (utxos.length > 0) fetcher.addUTxOs(utxos);

  return { account, ownerAddress, ownerKeyHash };
}

function assertOwnerOnlyAndValueConserved(built: BuiltTx, ownerKeyHash: string) {
  expect(built.redeemers).toEqual([]);
  expect(built.signers.keyHashes).toEqual([ownerKeyHash]);
  expect(requiredSigners(built.tx, built.inputs).keyHashes).toEqual([ownerKeyHash]);

  const inputTotal = built.inputs.reduce((sum, u) => sum + u.value.lovelace, 0n);
  const outputTotal = built.outputs.reduce((sum, o) => sum + o.value.lovelace, 0n);
  expect(built.fee).toBeGreaterThan(0n);
  expect(outputTotal + built.fee).toBe(inputTotal);
}

describe.runIf(hasBundledBlueprint())("Account.reclaim (offline)", () => {
  it("reclaims everything from two UTxOs with fee paid from reclaimed funds and one output to the wallet", async () => {
    const { account, ownerAddress, ownerKeyHash } = await setupOffline({
      baseUtxos: [4_000_000n, 6_000_000n],
      walletUtxos: [],
    });

    const built = await account.reclaim();

    expect(built.inputs).toHaveLength(2);
    expect(built.selectedInputs).toHaveLength(0);
    expect(built.outputs).toHaveLength(1);
    expect(built.outputs[0]!.address).toBe(ownerAddress);
    expect(built.outputs[0]!.value.lovelace).toBe(10_000_000n - built.fee);
    assertOwnerOnlyAndValueConserved(built, ownerKeyHash);
  });

  it("reclaims a partial amount with remainder back at the account address and fee from a wallet input", async () => {
    const { account, ownerAddress, ownerKeyHash } = await setupOffline({
      baseUtxos: [10_000_000n],
      walletUtxos: [5_000_000n],
    });

    const built = await account.reclaim(3_000_000n);

    expect(built.inputs).toHaveLength(2);
    expect(built.selectedInputs).toHaveLength(1);
    expect(built.selectedInputs[0]!.address).toBe(ownerAddress);

    const reclaimOut = built.outputs.find((o) => o.label === "reclaim");
    const remainderOut = built.outputs.find((o) => o.label === "accountRemainder");
    const walletChangeOuts = built.outputs.filter(
      (o) => o.address === ownerAddress && o.label !== "reclaim",
    );

    expect(reclaimOut).toBeDefined();
    expect(reclaimOut!.address).toBe(ownerAddress);
    expect(reclaimOut!.value.lovelace).toBe(3_000_000n);

    expect(remainderOut).toBeDefined();
    expect(remainderOut!.address).toBe(account.baseAddress);
    expect(remainderOut!.value.lovelace).toBe(7_000_000n);

    expect(walletChangeOuts).toHaveLength(1);
    expect(walletChangeOuts[0]!.value.lovelace).toBe(5_000_000n - built.fee);

    assertOwnerOnlyAndValueConserved(built, ownerKeyHash);
  });

  it("rejects a partial amount whose remainder falls below the minimum output with no second UTxO", async () => {
    const { account } = await setupOffline({
      baseUtxos: [5_000_000n],
      walletUtxos: [5_000_000n],
    });

    await expect(account.reclaim(4_500_000n)).rejects.toThrow(/reclaim all funds instead/i);
  });

  it("rejects an amount above the balance", async () => {
    const { account } = await setupOffline({
      baseUtxos: [5_000_000n],
      walletUtxos: [5_000_000n],
    });

    await expect(account.reclaim(6_000_000n)).rejects.toThrow(/only holds/i);
  });

  it("rejects zero", async () => {
    const { account } = await setupOffline({
      baseUtxos: [5_000_000n],
      walletUtxos: [5_000_000n],
    });

    await expect(account.reclaim(0n)).rejects.toThrow(/must be positive/i);
  });

  it("rejects an amount below the minimum output before building", async () => {
    const { account } = await setupOffline({
      baseUtxos: [10_000_000n],
      walletUtxos: [],
    });

    await expect(account.reclaim(500_000n)).rejects.toThrow(/below the ledger minimum output/i);
  });
});

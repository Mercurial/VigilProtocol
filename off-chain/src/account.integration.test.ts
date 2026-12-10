import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  deserializeAddress,
  MeshWallet,
  minCoin,
  output,
  serializeData,
  serializePoolId,
  YaciProvider,
} from "@meshsdk/core";
import { credentialToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  Account,
  calculateFee,
  DEFAULT_FEE_BPS,
  feeOutputLovelace,
  hasBundledBlueprint,
} from "./account.js";
import { resolveNetwork, signAndSubmit, waitForTx, waitUntil } from "./node.js";
import {
  launchSettings,
  ProtocolSettings,
  toPoolKeyHash,
  type VigilConfig,
} from "./settings.js";

// End-to-end integration test against a local Yaci DevKit devnet (with 60s
// epochs so staking rewards arrive within ~4 minutes). Self-skips when no
// devnet is running unless CARDANO_INIT_REQUIRE_DEVNET is set.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Vigil Account + Settings on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error(
    `timed out waiting for the devnet to reach the expected state (last=${JSON.stringify(
      last,
      (_, v) => (typeof v === "bigint" ? v.toString() : v),
    )})`,
  );
}

async function freshWallet(provider: YaciProvider) {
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
  return { wallet, address, pkh, words };
}

async function fundWallet(provider: YaciProvider, address: string) {
  await provider.addressTopup(address, "10"); // collateral
  await provider.addressTopup(address, "20000");
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (utxos) => utxos.length >= 2,
  );
}

async function addressLovelace(provider: YaciProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce((sum, u) => {
    const coin = u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";
    return sum + BigInt(coin);
  }, 0n);
}

async function discoverDevnetPool(provider: YaciProvider): Promise<{
  poolHash: string;
  poolBech32: string;
}> {
  const candidates: unknown[] = [];
  try {
    const block = (await provider.get("blocks/latest")) as { slot_leader?: string };
    if (block?.slot_leader) candidates.push(block.slot_leader);
  } catch {
    // try other endpoints
  }
  for (const path of ["pools/registrations", "pools"]) {
    try {
      const res = (await provider.get(path)) as Array<string | { pool_id?: string }>;
      if (Array.isArray(res)) {
        for (const item of res) {
          candidates.push(typeof item === "string" ? item : item?.pool_id);
        }
      }
    } catch {
      // endpoint not served by this indexer
    }
  }
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    try {
      const poolHash = toPoolKeyHash(raw);
      return { poolHash, poolBech32: serializePoolId(poolHash) };
    } catch {
      // skip non-pool slot leaders
    }
  }
  throw new Error("Could not discover a stake pool id from the devnet indexer");
}

(canRun ? describe : describe.skip)("Vigil Account + Settings on a Yaci devnet", () => {
  it(
    "runs full lifecycle: settings, open, deposit, rebalance, pause/unpause, negative checks, withdraw with fee, close, reclaim",
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const { poolHash, poolBech32 } = await discoverDevnetPool(provider);

      const admin = await freshWallet(provider);
      const owner = await freshWallet(provider);
      const operator = await freshWallet(provider);
      const treasury = await freshWallet(provider);

      // Sequential topups: the devnet faucet spends a single UTxO chain.
      for (const addr of [admin.address, owner.address, operator.address]) {
        await fundWallet(provider, addr);
      }

      const network = await resolveNetwork(
        {
          network: "preview",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: admin.words,
        },
        provider,
      );

      // 1. Launch Settings with one group containing the devnet pool.
      const initialConfig: VigilConfig = {
        operator: { kind: "key", hash: operator.pkh },
        paused: false,
        groups: { core: [poolHash] },
      };
      const launch = await launchSettings({
        provider,
        wallet: admin.wallet,
        network,
        applyDelay: 0,
        config: initialConfig,
      });
      await waitForTx(provider, await signAndSubmit(launch.built), admin.address);

      const settings = new ProtocolSettings({
        provider,
        wallet: admin.wallet,
        network,
        deployment: launch.deployment,
      });
      expect(await settings.read()).toEqual({ config: initialConfig, pending: null });

      const applySettings = async (nextConfig: VigilConfig) => {
        // Short propose TTL (15s on 1s devnet blocks) keeps the test fast.
        const proposal = await settings.propose(nextConfig, { ttlMs: 15_000 });
        await waitForTx(provider, await signAndSubmit(proposal.built), admin.address);
        await waitUntil(provider, proposal.applyAfter);
        await waitForTx(provider, await signAndSubmit(await settings.apply()), admin.address);
        expect(await settings.read()).toEqual({ config: nextConfig, pending: null });
      };

      // 2. Owner opens an account and deposits ADA to its base address.
      const account = new Account({
        params: {
          ownerKeyHash: owner.pkh,
          settingsPolicy: settings.ref.policyId,
          settingsTokenName: settings.ref.tokenName,
          group: "core",
          feeBps: DEFAULT_FEE_BPS,
          treasury: treasury.address,
        },
        provider,
        network,
        wallet: owner.wallet,
      });

      const openTx = await signAndSubmit(await account.open(poolBech32));
      await waitForTx(provider, openTx, owner.address);

      const opened = await poll(
        () => account.status(),
        (s) => s.active && s.poolId === poolBech32,
      );
      expect(opened.active).toBe(true);
      expect(opened.poolId).toBe(poolBech32);

      const depositLovelace = 10_000_000_000n;
      const depositTx = await signAndSubmit(await account.deposit(depositLovelace));
      await waitForTx(provider, depositTx, owner.address);

      const funded = await poll(
        () => account.status(),
        (s) => s.controlledStake >= depositLovelace,
      );
      expect(funded.controlledStake).toBeGreaterThanOrEqual(depositLovelace);

      // 3. Operator rebalances within the group (re-delegating to same pool is valid).
      const rebalanceTx = await signAndSubmit(
        await account.rebalance(poolBech32, operator.wallet),
      );
      await waitForTx(provider, rebalanceTx, operator.address);

      // 4. Operator attempt to delegate outside the group fails at build time in the script.
      const outsidePool = "ab".repeat(28);
      await expect(account.rebalance(outsidePool, operator.wallet)).rejects.toThrow(
        /script evaluation failed/i,
      );

      // 5. Operator attempt to withdraw fails at build time in the script.
      await expect(account.withdraw(operator.wallet)).rejects.toThrow(
        /script evaluation failed/i,
      );

      // 6. Settings propose + apply: pause blocks the operator while owner can still act;
      //    unpause restores operator rebalance. Runs while staking warmup ticks.
      await applySettings({ ...initialConfig, paused: true });
      await expect(account.rebalance(poolBech32, operator.wallet)).rejects.toThrow(
        /script evaluation failed/i,
      );
      // Owner is never blocked by pause (zero-reward withdrawal succeeds with no fee output).
      const ownerWhilePausedTx = await signAndSubmit(await account.withdraw());
      await waitForTx(provider, ownerWhilePausedTx, owner.address);

      await applySettings(initialConfig);
      const resumedRebalanceTx = await signAndSubmit(
        await account.rebalance(poolBech32, operator.wallet),
      );
      await waitForTx(provider, resumedRebalanceTx, operator.address);

      // 7. Wait for staking rewards to arrive (~4 one-minute epochs on devnet).
      await poll(
        () => account.status(),
        (s) => s.withdrawableRewards > 0n,
        100,
        5_000,
      );

      // 8. Owner withdraws with fee; treasury receives exact tagged fee output,
      //    and withdrawable rewards drop to zero.
      const withdrawBuilt = await account.withdraw();
      const withdrawnAmount = withdrawBuilt.parts.reduce(
        (sum, p) => (p.kind === "withdrawal" && p.amount !== undefined ? sum + BigInt(p.amount) : sum),
        0n,
      );
      expect(withdrawnAmount).toBeGreaterThan(0n);

      const expectedFee = calculateFee(withdrawnAmount, DEFAULT_FEE_BPS);
      expect(expectedFee).toBeGreaterThan(0n);
      const protoParams = await provider.fetchProtocolParameters();
      const minFeeUtxo = minCoin(
        output({
          address: treasury.address,
          value: { lovelace: expectedFee },
          datum: {
            type: "inline",
            data: credentialToData({ kind: "script", hash: account.scriptHash }),
          },
        }),
        protoParams,
      );
      const expectedFeePaid = feeOutputLovelace(withdrawnAmount, DEFAULT_FEE_BPS, minFeeUtxo);

      const withdrawTx = await signAndSubmit(withdrawBuilt);
      await waitForTx(provider, withdrawTx, treasury.address);

      const treasuryUtxos = await provider.fetchAddressUTxOs(treasury.address);
      const feeUtxo = treasuryUtxos.find((u) => u.input.txHash === withdrawTx);
      expect(feeUtxo, "treasury must receive a fee UTxO").toBeDefined();

      const paidLovelace = BigInt(
        feeUtxo!.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
      );
      expect(paidLovelace).toBe(expectedFeePaid);

      const expectedDatumHex = serializeData(
        credentialToData({ kind: "script", hash: account.scriptHash }),
        "Mesh",
      );
      expect(feeUtxo!.output.plutusData).toBe(expectedDatumHex);

      const afterWithdraw = await poll(
        () => account.status(),
        (s) => s.withdrawableRewards === 0n,
        15,
        1_000,
      );
      expect(afterWithdraw.withdrawableRewards).toBe(0n);

      // Wait for owner change output to settle before measuring close refund delta.
      await waitForTx(provider, withdrawTx, owner.address);

      // 9. Owner closes the account and receives the 2 ADA stake deposit refund.
      const ownerBeforeClose = await addressLovelace(provider, owner.address);
      const closeBuilt = await account.close();

      // Account for any extra rewards if an epoch boundary ticked right before close.
      const closeWithdrawn = closeBuilt.parts.reduce((sum, p) => {
        if (p.kind === "withdrawal" && p.amount !== undefined) return sum + BigInt(p.amount);
        return sum;
      }, 0n);
      const closeFeeUtxo = closeBuilt.outputs.find((o) => o.label === "treasuryFee");
      const closeFeePaid = closeFeeUtxo ? closeFeeUtxo.value.lovelace : 0n;

      const closeTx = await signAndSubmit(closeBuilt);
      await waitForTx(provider, closeTx, owner.address);

      const ownerAfterClose = await addressLovelace(provider, owner.address);
      const depositRefund =
        ownerAfterClose - ownerBeforeClose + closeBuilt.fee + closeFeePaid - closeWithdrawn;
      expect(depositRefund).toBe(2_000_000n);

      const closed = await poll(
        () => account.status(),
        (s) => !s.active,
      );
      expect(closed.active).toBe(false);

      // 10. Owner reclaims deposited ADA from the account's base address (partial + full).
      expect(await addressLovelace(provider, account.baseAddress)).toBe(depositLovelace);
      const ownerBeforeReclaim = await addressLovelace(provider, owner.address);

      const partialBuilt = await account.reclaim(3_000_000_000n);
      await waitForTx(provider, await signAndSubmit(partialBuilt), owner.address);
      expect(await addressLovelace(provider, account.baseAddress)).toBe(7_000_000_000n);

      const fullBuilt = await account.reclaim();
      await waitForTx(provider, await signAndSubmit(fullBuilt), owner.address);
      expect(await addressLovelace(provider, account.baseAddress)).toBe(0n);

      const ownerAfterReclaim = await addressLovelace(provider, owner.address);
      expect(
        ownerAfterReclaim - ownerBeforeReclaim + partialBuilt.fee + fullBuilt.fee,
      ).toBe(depositLovelace);
    },
    660_000,
  );
});

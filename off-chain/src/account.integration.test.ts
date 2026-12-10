import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  certificate,
  deserializeAddress,
  MeshWallet,
  minCoin,
  output,
  serializeData,
  serializePoolId,
  serializeRewardAddress,
  TxBuilder,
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
import { discoverAccounts, fetchVigilMetadataEntries } from "./discovery.js";
import { decodeVigilMetadata } from "./metadata.js";
import {
  abortError,
  pollUntil,
  resolveNetwork,
  signAndSubmit,
  wait,
  waitForTx,
  waitUntil,
  type WaitOptions,
} from "./node.js";
import { runOperatorPass } from "./operator.js";
import type { PoolEpochMetrics, PoolMetrics } from "./optimizer.js";
import type { PoolSource } from "./pools.js";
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

const STEP_TIMEOUTS = {
  discoverPool: 20_000,
  fundWallets: 90_000,
  resolveNetwork: 20_000,
  launchSettings: 35_000,
  openAccount: 35_000,
  deposit: 35_000,
  discoverAndHealthyPass: 35_000,
  operatorRebalance: 35_000,
  negativeChecks: 20_000,
  pauseSettings: 75_000,
  pausedChecks: 35_000,
  unpauseSettings: 75_000,
  resumedRebalance: 35_000,
  waitForRewards: 300_000,
  withdrawWithFee: 75_000,
  registerSecondPool: 45_000,
  addSecondPoolSettings: 75_000,
  operatorMovePass: 60_000,
  closeAccount: 75_000,
  reclaimDeposit: 45_000,
} as const;

const TEST_TIMEOUT_MS =
  Object.values(STEP_TIMEOUTS).reduce((sum, ms) => sum + ms, 0) + 30_000;

type StepContext = {
  name: string;
  deadline: number;
  signal: AbortSignal;
  last?: string;
};

const fmt = (v: unknown) =>
  v instanceof Error ? v.message : typeof v === "string" ? v
    : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

let runStart = 0;
let stepCtx: StepContext | null = null;

function requireStep(caller: string): StepContext {
  if (stepCtx === null) throw new Error(`${caller}() must be called inside step()`);
  return stepCtx;
}

function stepWait(): [number, WaitOptions] {
  const ctx = requireStep("wait");
  return [
    Math.max(1, ctx.deadline - Date.now()),
    {
      intervalMs: 1_500,
      signal: ctx.signal,
      onStatus: (status) => {
        ctx.last = status;
      },
    },
  ];
}

async function submit(built: BuiltTx, signers?: MeshWallet[]): Promise<string> {
  const ctx = requireStep("submit");
  if (ctx.signal.aborted) throw abortError(ctx.signal, `${ctx.name}: step ended`);
  if (signers) {
    await built.sign({ signers });
    await built.submit();
    return built.txHash;
  }
  return signAndSubmit(built);
}

async function step<T>(name: string, timeoutMs: number, fn: () => Promise<T>): Promise<T> {
  if (stepCtx !== null) {
    throw new Error(`step("${name}") cannot run while step("${stepCtx.name}") is active`);
  }
  console.log(`[+${((Date.now() - runStart) / 1000).toFixed(1)}s] ${name}`);
  const controller = new AbortController();
  const ctx: StepContext = {
    name,
    deadline: Date.now() + timeoutMs,
    signal: controller.signal,
  };
  stepCtx = ctx;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = fn();
    work.catch(() => {});
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => {
        const err = new Error(`${name}: timed out after ${timeoutMs}ms`);
        controller.abort(err);
        rej(err);
      }, timeoutMs);
    });
    return await Promise.race([work, timeout]);
  } catch (err) {
    if (err instanceof Error) {
      if (
        ctx.last &&
        err.message.startsWith(`${name}: timed out`) &&
        !err.message.endsWith(`(${ctx.last})`)
      ) {
        throw new Error(`${err.message} (${ctx.last})`, { cause: err });
      }
      if (!err.message.startsWith(`${name}:`)) {
        throw new Error(`${name}: ${err.message}`, { cause: err });
      }
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (!controller.signal.aborted) controller.abort(new Error(`${name}: step ended`));
    ctx.deadline = 0;
    if (stepCtx === ctx) stepCtx = null;
  }
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean = () => true,
  ms = 1_500,
): Promise<T> {
  const ctx = requireStep("poll");
  return pollUntil(ctx.name, fn, ok, Math.max(1, ctx.deadline - Date.now()), {
    intervalMs: ms,
    signal: ctx.signal,
    onStatus: (status) => {
      ctx.last = status;
    },
    formatValue: fmt,
  });
}

function staticEpochs(ret: number): PoolEpochMetrics[] {
  return Array.from({ length: 5 }, (_, i) => ({
    epoch: 10 - i,
    blocks: 10,
    delegatorReturn: ret,
  }));
}

function staticPoolMetrics(id: string, overrides: Partial<PoolMetrics> = {}): PoolMetrics {
  return {
    id,
    ticker: null,
    name: null,
    retired: false,
    retiringEpoch: null,
    saturation: 0.3,
    margin: 0.01,
    fixedCost: 340_000_000n,
    pledge: 100_000_000n,
    pledgeMet: true,
    recent: staticEpochs(0.03),
    ...overrides,
  };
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
  // Wait for each top-up to be indexed before requesting the next.
  for (const ada of ["10", "20000"]) {
    const target = (await poll(() => addressLovelace(provider, address))) + BigInt(ada) * 1_000_000n;
    await poll(() => provider.addressTopup(address, ada));
    await poll(() => addressLovelace(provider, address), (bal) => bal >= target);
  }
}

async function addressLovelace(provider: YaciProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce((sum, u) => {
    const coin = u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";
    return sum + BigInt(coin);
  }, 0n);
}

type DevnetTip = { epoch: number; epochSlot: number; height: number };

async function readDevnetTip(provider: YaciProvider): Promise<DevnetTip | null> {
  try {
    const b = (await provider.get("blocks/latest")) as {
      epoch?: number;
      epoch_slot?: number;
      height?: number;
    };
    if (typeof b?.epoch === "number" && typeof b?.height === "number") {
      return { epoch: b.epoch, epochSlot: b.epoch_slot ?? -1, height: b.height };
    }
  } catch {
    // best-effort diagnostic
  }
  return null;
}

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

function isRetryableRewardSubmitError(err: unknown): boolean {
  const text = errorChainText(err);
  return (
    text.includes("ConwayIncompleteWithdrawals") ||
    text.includes("WithdrawalsNotInRewards") ||
    text.includes("StakeKeyHasNonZeroAccountBalanceDELEG") ||
    text.includes("BadInputsUTxO") ||
    text.includes("StakeKeyNotRegisteredDELEG")
  );
}

async function isTxIndexedForAddress(
  provider: YaciProvider,
  txHash: string,
  address: string,
): Promise<boolean> {
  try {
    const [txUtxos, addrUtxos] = await Promise.all([
      provider.fetchUTxOs(txHash),
      provider.fetchAddressUTxOs(address),
    ]);
    return txUtxos.length > 0 && addrUtxos.some((u) => u.input.txHash === txHash);
  } catch {
    return false;
  }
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
    "runs full lifecycle: settings, open, discovery, operator stay, deposit, rebalance, pause/unpause, negative checks, withdraw with fee, second pool, operator move, close, reclaim",
    async () => {
      runStart = Date.now();
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const { poolHash, poolBech32 } = await step("0. discover pool", STEP_TIMEOUTS.discoverPool, () =>
        poll(() => discoverDevnetPool(provider)),
      );

      const admin = await freshWallet(provider);
      const owner = await freshWallet(provider);
      const operator = await freshWallet(provider);
      const treasury = await freshWallet(provider);

      // Sequential topups: the devnet faucet spends a single UTxO chain.
      await step("0. fund wallets", STEP_TIMEOUTS.fundWallets, async () => {
        for (const addr of [admin.address, owner.address, operator.address]) {
          await fundWallet(provider, addr);
        }
      });

      const network = await step("0. resolve network", STEP_TIMEOUTS.resolveNetwork, () => poll(() => resolveNetwork(
        {
          network: "preview",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
        },
        provider,
      )));

      // 1. Launch Settings with one group containing the devnet pool.
      const initialConfig: VigilConfig = {
        operator: { kind: "key", hash: operator.pkh },
        paused: false,
        groups: { core: [poolHash] },
      };
      const { settings, deployment } = await step(
        "1. launch settings",
        STEP_TIMEOUTS.launchSettings,
        async () => {
          const launch = await launchSettings({
            provider,
            wallet: admin.wallet,
            network,
            applyDelay: 0,
            config: initialConfig,
          });
          await waitForTx(provider, await submit(launch.built), admin.address, ...stepWait());

          const settings = new ProtocolSettings({
            provider,
            wallet: admin.wallet,
            network,
            deployment: launch.deployment,
          });
          expect(await settings.read()).toEqual({ config: initialConfig, pending: null });
          return { settings, deployment: launch.deployment };
        },
      );

      const applySettings = (label: string, timeoutMs: number, nextConfig: VigilConfig) =>
        step(label, timeoutMs, async () => {
          // 30s TTL gives margin for block inclusion while fitting inside reward warmup.
          const proposal = await settings.propose(nextConfig, { ttlMs: 30_000 });
          await waitForTx(provider, await submit(proposal.built), admin.address, ...stepWait());
          await waitUntil(provider, proposal.applyAfter, ...stepWait());
          await waitForTx(provider, await submit(await settings.apply()), admin.address, ...stepWait());
          expect(await settings.read()).toEqual({ config: nextConfig, pending: null });
        });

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

      const openTx = await step("2a. open account", STEP_TIMEOUTS.openAccount, async () => {
        const txHash = await submit(await account.open(poolBech32));
        await waitForTx(provider, txHash, owner.address, ...stepWait());

        const opened = await poll(
          () => account.status(),
          (s) => s.active && s.poolId === poolBech32,
        );
        expect(opened.active).toBe(true);
        expect(opened.poolId).toBe(poolBech32);
        return txHash;
      });

      const depositLovelace = 10_000_000_000n;
      const depositTip = await step("2b. deposit", STEP_TIMEOUTS.deposit, async () => {
        const depositTx = await submit(await account.deposit(depositLovelace));
        await waitForTx(provider, depositTx, owner.address, ...stepWait());

        const funded = await poll(
          () => account.status(),
          (s) => s.controlledStake >= depositLovelace,
        );
        expect(funded.controlledStake).toBeGreaterThanOrEqual(depositLovelace);
        return readDevnetTip(provider);
      });

      const operatorAdmission = {
        treasury: treasury.address,
        minFeeBps: DEFAULT_FEE_BPS,
        minStakeLovelace: 100_000_000n,
      };

      // 2c. Discover the opened account via metadata label 84445 and confirm an
      //     operator pass leaves a healthy account in place.
      const metadataSource = { kind: "yaci" as const, url: indexerUrl };
      await step("2c. discover account & healthy operator pass", STEP_TIMEOUTS.discoverAndHealthyPass, async () => {
        const openMetaEntry = await poll(
          async () => {
            const entries = await fetchVigilMetadataEntries(metadataSource);
            return entries.find((e) => e.txHash === openTx);
          },
          (e) => e !== undefined,
        );
        console.log(`[metadata:open] tx=${openTx} payload=${JSON.stringify(openMetaEntry!.metadata)}`);
        expect(decodeVigilMetadata(openMetaEntry!.metadata)).toEqual({
          version: 1,
          type: "open",
          owner: { kind: "key", hash: owner.pkh },
          group: "core",
          treasury: treasury.address,
          feeBps: DEFAULT_FEE_BPS,
        });

        const discovered = await discoverAccounts({
          provider,
          source: metadataSource,
          settingsRef: settings.ref,
          networkId: 0,
        });
        expect(discovered).toContainEqual({
          ownerKeyHash: owner.pkh,
          ownerKind: "key",
          settingsPolicy: settings.ref.policyId,
          settingsTokenName: settings.ref.tokenName,
          group: "core",
          feeBps: DEFAULT_FEE_BPS,
          treasury: treasury.address,
        });

        const healthySource: PoolSource = {
          fetchPools: async () => [staticPoolMetrics(poolBech32)],
        };
        const stayPass = await runOperatorPass({
          provider,
          wallet: operator.wallet,
          network,
          deployment,
          poolSource: healthySource,
          accounts: discovered,
          admission: operatorAdmission,
          submit: (built) => submit(built),
        });
        expect(stayPass.status).toBe("ok");
        const entry = stayPass.accounts.find((a) => a.scriptHash === account.scriptHash);
        expect(entry).toBeDefined();
        expect(entry!.error).toBeUndefined();
        expect(entry!.poolBefore).toBe(poolBech32);
        expect(entry!.decision?.action).toBe("stay");
        expect(entry!.decision?.reason.code).toBe("healthy");
        expect(entry!.txHash).toBeNull();
        expect((await account.status()).poolId).toBe(poolBech32);
      });

      // 3. Operator rebalances within the group (re-delegating to same pool is valid).
      await step("3. operator rebalance", STEP_TIMEOUTS.operatorRebalance, async () => {
        const rebalanceTx = await submit(
          await account.rebalance(poolBech32, operator.wallet),
        );
        await waitForTx(provider, rebalanceTx, operator.address, ...stepWait());
      });

      // 4. Operator attempt to delegate outside the group fails at build time in the script.
      await step("4-5. negative operator checks", STEP_TIMEOUTS.negativeChecks, async () => {
        const outsidePool = "ab".repeat(28);
        await expect(account.rebalance(outsidePool, operator.wallet)).rejects.toThrow(
          /script evaluation failed/i,
        );

        // 5. Operator attempt to withdraw fails at build time in the script.
        await expect(account.withdraw(operator.wallet)).rejects.toThrow(
          /script evaluation failed/i,
        );
      });

      // 6. Settings propose + apply: pause blocks the operator while owner can still act;
      //    unpause restores operator rebalance. Runs while staking warmup ticks.
      await applySettings("6a. pause settings", STEP_TIMEOUTS.pauseSettings, {
        ...initialConfig,
        paused: true,
      });
      await step("6b. paused checks", STEP_TIMEOUTS.pausedChecks, async () => {
        await expect(account.rebalance(poolBech32, operator.wallet)).rejects.toThrow(
          /script evaluation failed/i,
        );
        // Owner is never blocked by pause (zero-reward withdrawal succeeds with no fee output).
        const ownerWhilePausedTx = await submit(await poll(() => account.withdraw()));
        await waitForTx(provider, ownerWhilePausedTx, owner.address, ...stepWait());
      });

      await applySettings("6c. unpause settings", STEP_TIMEOUTS.unpauseSettings, initialConfig);
      await step("6d. resumed rebalance", STEP_TIMEOUTS.resumedRebalance, async () => {
        const resumedRebalanceTx = await submit(
          await account.rebalance(poolBech32, operator.wallet),
        );
        await waitForTx(provider, resumedRebalanceTx, operator.address, ...stepWait());
      });

      // 7. Wait for staking rewards to arrive (~4 one-minute epochs on devnet).
      //    Wait on `blocks/latest` until the reward epoch arrives before calling
      //    `account.status()` (Yaci Store's N2C local-state query can error or
      //    stall across intermediate epoch boundaries where rewards are still 0).
      await step("7. wait for staking rewards", STEP_TIMEOUTS.waitForRewards, async () => {
        if (depositTip !== null) {
          const targetEpoch = depositTip.epoch + 4;
          await poll(
            () => readDevnetTip(provider),
            (t) => t !== null && t.epoch >= targetEpoch,
            5_000,
          );
        }
        await poll(
          () => account.status(),
          (s) => s.withdrawableRewards > 0n,
          2_000,
        );
      });

      // 8. Owner withdraws with fee; treasury receives exact tagged fee output,
      //    and withdrawable rewards drop to zero.
      //    Rebuilds and resubmits if an epoch boundary invalidates the tx (or
      //    if blocks advance without including it), while recognising when an
      //    earlier submission already landed on chain and the indexer is lagging.
      await step("8. withdraw with fee", STEP_TIMEOUTS.withdrawWithFee, async () => {
        const ctx = requireStep("withdraw");
        type Attempt = {
          txHash: string;
          built: BuiltTx;
          withdrawnAmount: bigint;
          expectedFeePaid: bigint;
          buildTip: DevnetTip | null;
        };
        const submitted: Attempt[] = [];
        let confirmed: Attempt | null = null;
        let landedOnNode = false;
        const protoParams = await poll(() => provider.fetchProtocolParameters());

        const findIndexed = async (): Promise<Attempt | null> => {
          for (const a of submitted) {
            if (await isTxIndexedForAddress(provider, a.txHash, treasury.address)) return a;
          }
          return null;
        };

        while (confirmed === null) {
          if (ctx.signal.aborted) throw abortError(ctx.signal, `${ctx.name}: step ended`);
          const buildTip = await readDevnetTip(provider);
          const withdrawBuilt = await poll(() => account.withdraw());
          const withdrawnAmount = withdrawBuilt.parts.reduce(
            (sum, p) =>
              p.kind === "withdrawal" && p.amount !== undefined ? sum + BigInt(p.amount) : sum,
            0n,
          );
          if (withdrawnAmount === 0n) {
            // Only possible on a retry after a prior submission already landed on node.
            if (submitted.length > 0) {
              confirmed = (await poll(findIndexed, (a) => a !== null))!;
              break;
            }
            throw new Error("Expected positive withdrawable rewards before withdrawing");
          }

          const expectedFee = calculateFee(withdrawnAmount, DEFAULT_FEE_BPS);
          expect(expectedFee).toBeGreaterThan(0n);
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

          let txHash: string;
          try {
            txHash = await submit(withdrawBuilt);
          } catch (err) {
            if (!isRetryableRewardSubmitError(err)) throw err;
            // Kept for the step's timeout error, so a rejection that never stops is named.
            ctx.last = `last submit rejected: ${errorChainText(err).slice(0, 300)}`;
            console.log(
              `[withdraw retry] submit rejected at ep=${buildTip?.epoch}:${buildTip?.epochSlot} (${errorChainText(err).slice(0, 140)})`,
            );
            const found = await findIndexed();
            if (found) {
              confirmed = found;
              break;
            }
            await wait(1_500, ctx.signal);
            continue;
          }

          const attempt: Attempt = {
            txHash,
            built: withdrawBuilt,
            withdrawnAmount,
            expectedFeePaid,
            buildTip,
          };
          submitted.push(attempt);

          // Wait in 12s windows so we distinguish indexer lag from an evicted/dropped tx.
          while (confirmed === null) {
            const [remaining, waitOpts] = stepWait();
            const windowMs = Math.min(12_000, remaining);
            try {
              await waitForTx(provider, txHash, treasury.address, windowMs, waitOpts);
              confirmed = attempt;
              break;
            } catch (err) {
              if (ctx.signal.aborted) throw err;
              const found = await findIndexed();
              if (found) {
                confirmed = found;
                break;
              }
              const nowTip = await readDevnetTip(provider);
              const nowStatus = await poll(() => account.status());
              ctx.last =
                `tx=${txHash.slice(0, 12)} build=${buildTip?.epoch}:${buildTip?.epochSlot}@h${buildTip?.height} ` +
                `now=${nowTip?.epoch}:${nowTip?.epochSlot}@h${nowTip?.height} rewards=${nowStatus.withdrawableRewards}`;

              // Prior tx already landed on cardano-node; indexer is catching up — keep waiting.
              // Remember `landedOnNode` so a later epoch boundary crediting fresh rewards never
              // tricks us into rebuilding a withdrawal that already spent the owner's inputs.
              if (nowStatus.withdrawableRewards === 0n) landedOnNode = true;
              if (landedOnNode) {
                ctx.last =
                  `tx=${txHash.slice(0, 12)} landed on node but Yaci Store indexer stuck at ` +
                  `${nowTip?.epoch}:${nowTip?.epochSlot}@h${nowTip?.height} (rewards=${nowStatus.withdrawableRewards})`;
                console.log(`[withdraw wait] ${ctx.last}`);
                continue;
              }

              // Epoch boundary changed reward balance, or 5+ blocks passed without mining tx:
              // rebuild and resubmit.
              const rewardChanged = nowStatus.withdrawableRewards !== withdrawnAmount;
              const blocksMoved =
                buildTip !== null && nowTip !== null && nowTip.height >= buildTip.height + 5;
              if (rewardChanged || blocksMoved) {
                console.log(`[withdraw retry] ${ctx.last} (rebuilding)`);
                break;
              }
              // Indexer tip has not moved yet — keep waiting for it to catch up.
              console.log(`[withdraw wait] ${ctx.last} (indexer tip unchanged)`);
            }
          }
        }

        const { txHash: withdrawTx, expectedFeePaid, buildTip: confirmedBuildTip } = confirmed;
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
          async () => ({ status: await account.status(), tip: await readDevnetTip(provider) }),
          ({ status, tip }) =>
            status.withdrawableRewards === 0n ||
            (confirmedBuildTip !== null && tip !== null && tip.epoch > confirmedBuildTip.epoch),
          1_000,
        );
        if (
          confirmedBuildTip === null ||
          afterWithdraw.tip === null ||
          afterWithdraw.tip.epoch === confirmedBuildTip.epoch
        ) {
          expect(afterWithdraw.status.withdrawableRewards).toBe(0n);
        } else {
          console.log("[withdraw] a new epoch paid rewards before the zero-balance check; skipped");
        }

        // Wait for owner change output to settle before measuring close refund delta.
        await waitForTx(provider, withdrawTx, owner.address, ...stepWait());
      });

      // 8b-8d. Register a second stake pool on the devnet, add it to Settings, and
      //        verify an operator pass moves the discovered account to the second
      //        pool with label 84445 reason metadata, while a second pass stays.
      const { pool2Hash, pool2Bech32 } = await step(
        "8b. register second pool",
        STEP_TIMEOUTS.registerSecondPool,
        async () => {
          const poolCold = await freshWallet(provider);
          const adminStakeHash = deserializeAddress(admin.address).stakeCredentialHash;
          const protoParams = await provider.fetchProtocolParameters();
          const minCost = BigInt(protoParams.minPoolCost ?? "340000000");
          const cost = (minCost > 340_000_000n ? minCost : 340_000_000n).toString();

          const poolBuilder = new TxBuilder({ network, provider });
          const poolRegBuilt = await poolBuilder.build(
            [
              certificate.poolRegistration({
                params: {
                  operator: poolCold.pkh,
                  vrfKeyHash: "11".repeat(32),
                  pledge: "100000000",
                  cost,
                  margin: [1, 100],
                  rewardAddress: serializeRewardAddress(adminStakeHash, false, 0),
                  owners: [adminStakeHash],
                  relays: [],
                },
              }),
            ],
            { payer: admin.wallet },
          );
          const poolRegTx = await submit(poolRegBuilt, [admin.wallet, poolCold.wallet]);
          await waitForTx(provider, poolRegTx, admin.address, ...stepWait());
          return { pool2Hash: poolCold.pkh, pool2Bech32: serializePoolId(poolCold.pkh) };
        },
      );

      await applySettings("8c. add second pool to settings", STEP_TIMEOUTS.addSecondPoolSettings, {
        ...initialConfig,
        groups: { core: [poolHash, pool2Hash] },
      });

      await step("8d. operator pass moves account", STEP_TIMEOUTS.operatorMovePass, async () => {
        const discovered = await discoverAccounts({
          provider,
          source: metadataSource,
          settingsRef: settings.ref,
          networkId: 0,
        });
        expect(discovered.some((a) => a.ownerKeyHash === owner.pkh)).toBe(true);

        const retiringSource: PoolSource = {
          fetchPools: async () => [
            staticPoolMetrics(poolBech32, { retiringEpoch: 10 }),
            staticPoolMetrics(pool2Bech32, { saturation: 0.2 }),
          ],
        };

        const [confirmTimeoutMs, waitOptions] = stepWait();
        const movePass = await runOperatorPass({
          provider,
          wallet: operator.wallet,
          network,
          deployment,
          poolSource: retiringSource,
          accounts: discovered,
          admission: operatorAdmission,
          submit: (built) => submit(built),
          confirmTimeoutMs,
          waitOptions,
        });
        expect(movePass.status).toBe("ok");
        const moved = movePass.accounts.find((a) => a.scriptHash === account.scriptHash);
        expect(moved).toBeDefined();
        expect(moved!.error).toBeUndefined();
        expect(moved!.poolBefore).toBe(poolBech32);
        expect(moved!.decision).toEqual({
          action: "move",
          poolId: pool2Bech32,
          reason: { code: "retiring", retiringEpoch: 10 },
        });
        expect(moved!.txHash).toMatch(/^[0-9a-f]{64}$/);
        const moveTx = moved!.txHash!;

        const afterMove = await poll(
          () => account.status(),
          (s) => s.poolId === pool2Bech32,
        );
        expect(afterMove.poolId).toBe(pool2Bech32);

        const moveMetaEntry = await poll(
          async () => {
            const entries = await fetchVigilMetadataEntries(metadataSource);
            return entries.find((e) => e.txHash === moveTx);
          },
          (e) => e !== undefined,
        );
        console.log(`[metadata:rebalance] tx=${moveTx} payload=${JSON.stringify(moveMetaEntry!.metadata)}`);
        expect(decodeVigilMetadata(moveMetaEntry!.metadata)).toEqual({
          version: 1,
          type: "rebalance",
          accountHash: account.scriptHash,
          fromPool: poolBech32,
          toPool: pool2Bech32,
          reason: { code: "retiring", retiringEpoch: 10 },
          epoch: expect.any(Number),
        });

        const secondPass = await runOperatorPass({
          provider,
          wallet: operator.wallet,
          network,
          deployment,
          poolSource: retiringSource,
          accounts: discovered,
          admission: operatorAdmission,
          metadataSource,
          submit: (built) => submit(built),
        });
        expect(secondPass.status).toBe("ok");
        const stayed = secondPass.accounts.find((a) => a.scriptHash === account.scriptHash);
        expect(stayed).toBeDefined();
        expect(stayed!.error).toBeUndefined();
        expect(stayed!.poolBefore).toBe(pool2Bech32);
        expect(stayed!.decision?.action).toBe("stay");
        expect(stayed!.decision?.reason.code).toBe("healthy");
        expect(stayed!.txHash).toBeNull();
      });

      // 9. Owner closes the account and receives the 2 ADA stake deposit refund.
      //    Close also withdraws any rewards present, so it uses the same
      //    epoch-boundary rebuild/resubmit logic as step 8.
      await step("9. close account", STEP_TIMEOUTS.closeAccount, async () => {
        const ctx = requireStep("close");
        const ownerBeforeClose = await addressLovelace(provider, owner.address);

        type CloseAttempt = {
          txHash: string;
          built: BuiltTx;
          withdrawn: bigint;
          feePaid: bigint;
          buildTip: DevnetTip | null;
        };
        const submitted: CloseAttempt[] = [];
        let confirmed: CloseAttempt | null = null;
        let landedOnNode = false;

        const findIndexed = async (): Promise<CloseAttempt | null> => {
          for (const a of submitted) {
            if (await isTxIndexedForAddress(provider, a.txHash, owner.address)) return a;
          }
          return null;
        };

        while (confirmed === null) {
          if (ctx.signal.aborted) throw abortError(ctx.signal, `${ctx.name}: step ended`);
          const buildTip = await readDevnetTip(provider);
          const preStatus = await poll(() => account.status());
          if (!preStatus.active && submitted.length > 0) {
            confirmed = (await poll(findIndexed, (a) => a !== null))!;
            break;
          }

          const closeBuilt = await poll(() => account.close());
          // Account for any extra rewards if an epoch boundary ticked right before close.
          const closeWithdrawn = closeBuilt.parts.reduce((sum, p) => {
            if (p.kind === "withdrawal" && p.amount !== undefined) return sum + BigInt(p.amount);
            return sum;
          }, 0n);
          const closeFeeUtxo = closeBuilt.outputs.find((o) => o.label === "treasuryFee");
          const closeFeePaid = closeFeeUtxo ? closeFeeUtxo.value.lovelace : 0n;

          let closeTx: string;
          try {
            closeTx = await submit(closeBuilt);
          } catch (err) {
            if (!isRetryableRewardSubmitError(err)) throw err;
            // Kept for the step's timeout error, so a rejection that never stops is named.
            ctx.last = `last submit rejected: ${errorChainText(err).slice(0, 300)}`;
            console.log(
              `[close retry] submit rejected at ep=${buildTip?.epoch}:${buildTip?.epochSlot} (${errorChainText(err).slice(0, 140)})`,
            );
            const found = await findIndexed();
            if (found) {
              confirmed = found;
              break;
            }
            await wait(1_500, ctx.signal);
            continue;
          }

          const attempt: CloseAttempt = {
            txHash: closeTx,
            built: closeBuilt,
            withdrawn: closeWithdrawn,
            feePaid: closeFeePaid,
            buildTip,
          };
          submitted.push(attempt);

          while (confirmed === null) {
            const [remaining, waitOpts] = stepWait();
            const windowMs = Math.min(12_000, remaining);
            try {
              await waitForTx(provider, closeTx, owner.address, windowMs, waitOpts);
              confirmed = attempt;
              break;
            } catch (err) {
              if (ctx.signal.aborted) throw err;
              const found = await findIndexed();
              if (found) {
                confirmed = found;
                break;
              }
              const nowTip = await readDevnetTip(provider);
              const nowStatus = await poll(() => account.status());
              ctx.last =
                `tx=${closeTx.slice(0, 12)} build=${buildTip?.epoch}:${buildTip?.epochSlot}@h${buildTip?.height} ` +
                `now=${nowTip?.epoch}:${nowTip?.epochSlot}@h${nowTip?.height} active=${nowStatus.active} rewards=${nowStatus.withdrawableRewards}`;

              // Deregistration already landed on node; indexer is catching up.
              if (!nowStatus.active) landedOnNode = true;
              if (landedOnNode) {
                ctx.last =
                  `tx=${closeTx.slice(0, 12)} landed on node but Yaci Store indexer stuck at ` +
                  `${nowTip?.epoch}:${nowTip?.epochSlot}@h${nowTip?.height}`;
                console.log(`[close wait] ${ctx.last}`);
                continue;
              }

              const rewardChanged = nowStatus.withdrawableRewards !== closeWithdrawn;
              const blocksMoved =
                buildTip !== null && nowTip !== null && nowTip.height >= buildTip.height + 5;
              if (rewardChanged || blocksMoved) {
                console.log(`[close retry] ${ctx.last} (rebuilding)`);
                break;
              }
              console.log(`[close wait] ${ctx.last} (indexer tip unchanged)`);
            }
          }
        }

        const ownerAfterClose = await addressLovelace(provider, owner.address);
        const depositRefund =
          ownerAfterClose -
          ownerBeforeClose +
          confirmed.built.fee +
          confirmed.feePaid -
          confirmed.withdrawn;
        expect(depositRefund).toBe(2_000_000n);

        const closed = await poll(
          () => account.status(),
          (s) => !s.active,
        );
        expect(closed.active).toBe(false);
      });

      // 10. Owner reclaims deposited ADA from the account's base address (partial + full).
      await step("10. reclaim deposit", STEP_TIMEOUTS.reclaimDeposit, async () => {
        expect(await addressLovelace(provider, account.baseAddress)).toBe(depositLovelace);
        const ownerBeforeReclaim = await addressLovelace(provider, owner.address);

        const partialBuilt = await account.reclaim(3_000_000_000n);
        await waitForTx(provider, await submit(partialBuilt), owner.address, ...stepWait());
        expect(await addressLovelace(provider, account.baseAddress)).toBe(7_000_000_000n);

        const fullBuilt = await account.reclaim();
        await waitForTx(provider, await submit(fullBuilt), owner.address, ...stepWait());
        expect(await addressLovelace(provider, account.baseAddress)).toBe(0n);

        const ownerAfterReclaim = await addressLovelace(provider, owner.address);
        expect(
          ownerAfterReclaim - ownerBeforeReclaim + partialBuilt.fee + fullBuilt.fee,
        ).toBe(depositLovelace);
      });
    },
    TEST_TIMEOUT_MS,
  );
});

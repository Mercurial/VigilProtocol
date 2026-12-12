import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { MeshWallet, YaciProvider } from "@meshsdk/core";

import { DEFAULT_MIN_STAKE_LOVELACE } from "./account.js";
import type { DevnetRunKeys } from "./devnetSetup.js";
import { discoverAccounts, fetchVigilMetadataEntries } from "./discovery.js";
import {
  createMetadataLabelSource,
  createProvider,
  formatProviderError,
  type ProviderEnv,
  resolveNetwork,
} from "./node.js";
import { runOperatorPass } from "./operator.js";
import { formatDecision } from "./optimizer.js";
import type { PoolSource } from "./pools.js";
import { settingsRefFor } from "./settings.js";
import {
  DEVNET_COOLDOWN_EPOCHS,
  type DevnetPublicConfig,
  isSimPoolState,
  PoolSimulator,
  type SimulatorPoolsResponse,
} from "./simulator.js";

// Local devnet service: one small Node HTTP process (no framework) combining:
//   - Pool simulator HTTP API (`GET /health`, `GET /config`, `GET /pools`,
//     `POST /pools/:id/state`, `POST /topup`)
//   - Real block tracker polling Yaci Store for all registered pools
//   - Operator loop calling `runOperatorPass` on a short interval

export type DevnetServiceOptions = {
  env: ProviderEnv;
  runDir: string;
  /** The launcher just verified all five nodes and the Store. */
  chainVerified?: boolean;
  port?: number;
  /** Operator pass interval in seconds (default 15, so moves land well under 60s). */
  intervalSec?: number;
  /** Minimum stake for operator admission (default 100 ADA). */
  minStakeLovelace?: bigint;
  /** Time after which an unfinished pass is treated as stuck and replaced (default 75s). */
  operatorPassStaleMs?: number;
  /** Timeout for one Yaci faucet top-up request (default 30s). */
  topupTimeoutMs?: number;
};

type LatestBlockRaw = {
  hash?: string;
  epoch?: number;
  epoch_slot?: number;
  height?: number;
  slot?: number;
  time?: number;
  slot_leader?: string;
};

const MAX_BODY_BYTES = 16_384;
const MAX_TOPUP_ADA = 50_000;
const TIP_LAG_WARN_BLOCKS = 3;
// Longer than the 45s confirmation wait so a normal rebalance is never treated as stale.
const OPERATOR_PASS_STALE_MS = 75_000;
const DEFAULT_TOPUP_TIMEOUT_MS = 30_000;
const TOPUP_RETRY_DELAY_MS = 1_500;
// Matches the devnet's Shelley genesis `securityParam` (`k = 5`, produced by
// `--epoch-length 60 --block-time 2`); re-scanning the last k heights on each
// pass catches rollbacks and updates counts when a height's block hash changes.
export const DEVNET_ROLLBACK_WINDOW_BLOCKS = 5;
const execFileAsync = promisify(execFile);

type ProducersTopologyMeta = {
  mode: "docker" | "native";
  container?: string;
  cliBin: string;
  magic: number;
  node1Socket: string;
  producers: Array<{ ticker: string; socketPath: string }>;
};

async function querySocketTipBlock(
  meta: ProducersTopologyMeta,
  socketPath: string,
): Promise<number | null> {
  const cliArgs = [
    "latest",
    "query",
    "tip",
    "--testnet-magic",
    String(meta.magic),
    "--socket-path",
    socketPath,
  ];
  try {
    const { stdout } =
      meta.mode === "docker" && meta.container
        ? await execFileAsync("docker", ["exec", meta.container, meta.cliBin, ...cliArgs], {
            timeout: 5_000,
          })
        : await execFileAsync(meta.cliBin, cliArgs, { timeout: 5_000 });
    const parsed = JSON.parse(stdout) as { block?: unknown };
    return typeof parsed.block === "number" ? parsed.block : null;
  } catch {
    return null;
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    let total = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectBody(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        rejectBody(new Error("Invalid JSON body"));
      }
    });
    req.on("error", rejectBody);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

// Compare raw tips, not the simulator's scan cursor (which can lag during backfill).
export function createIndexerMonitor(
  now = () => performance.now(), log = console.warn, chainVerified = false, monitorNode = true,
) {
  let state: "starting" | "ok" | "stalled" = "starting";
  // A transport failure can mask a stall, but a reply alone cannot resolve it.
  let unreachable = false;
  let catchingUp = false;
  let storeBlock: number | null = null;
  let nodeBlock: number | null = null;
  let hash: string | undefined;
  let unchangedSince = 0;
  let lastSampleAt = 0;
  let lastNodeAt = 0;
  let nodeAtLastChange: number | null = null;
  let unavailableSince: number | null = null;

  function alert(problem: "stalled" | "unreachable") {
    if (state === "ok" && !unreachable) {
      const reason = problem === "stalled"
        ? `Indexer stopped at block ${storeBlock}; the chain is advancing.`
        : "Indexer unreachable.";
      log(`[devnet-service] ${reason} In another terminal run: just devnet-recover-store`);
    }
    if (problem === "unreachable") unreachable = true;
    else state = "stalled";
  }

  function clear(height: number, advanced: boolean) {
    if (state === "stalled" || unreachable) {
      // A reachable Store can serve its old cursor before catch-up starts.
      if (monitorNode && (advanced || unreachable)) catchingUp = true;
      const reason = advanced ? "advancing again" : unreachable ? "reachable again" : "near node-1";
      log(`[devnet-service] Indexer ${reason} at block ${height}.`);
    }
    state = "ok";
  }

  // Either timer can finish a fresh pair. Never infer a stall from time spent
  // backfilling history, or from a node sample before the 90s boundary.
  function compareTips() {
    if (!monitorNode || storeBlock === null || nodeBlock === null ||
        Math.abs(lastSampleAt - lastNodeAt) >= 10_000) return;
    const lag = nodeBlock - storeBlock;
    if (lag >= 10) catchingUp = true;
    // A recent tip can still show lag during failed reads, but not recovery or a stall.
    if (unavailableSince !== null) return;
    nodeAtLastChange ??= nodeBlock;
    if (Math.abs(lag) <= 3) {
      catchingUp = false;
      if (state === "stalled") clear(storeBlock, false);
    }
    if (state !== "starting" && Math.min(lastSampleAt, lastNodeAt) - unchangedSince >= 90_000 &&
        nodeBlock - nodeAtLastChange >= 10 && lag >= 10) alert("stalled");
  }

  return {
    store(height: number | null, blockHash?: string) {
      if (height === null) {
        unavailableSince ??= now();
        // Ignore brief request failures and never suggest restarting during bootstrap.
        if (state !== "starting" && now() - unavailableSince >= 15_000) alert("unreachable");
        return;
      }
      unavailableSince = null;
      if (state === "starting" && chainVerified) state = "ok";
      lastSampleAt = now();
      const advanced = storeBlock !== null && height > storeBlock;
      if (advanced || (unreachable && state !== "stalled")) clear(height, advanced);
      unreachable = false;
      if (height !== storeBlock || blockHash !== hash) {
        storeBlock = height;
        hash = blockHash;
        unchangedSince = lastSampleAt;
        nodeAtLastChange = null;
      }
      compareTips();
    },
    node(height: number | null) {
      nodeBlock = height;
      lastNodeAt = now();
      compareTips();
    },
    status: () => ({
      state: unreachable ? "unreachable" : catchingUp && state === "ok" ? "catchingUp" : state,
      storeBlock, nodeBlock,
    }),
  };
}

export type BlockSyncState = {
  currentEpoch: number;
  epochSlot: number;
  slotTimeMs: number;
  lastScannedHeight: number;
};

/**
 * Single-flight block scanner for Yaci Store. Concurrent calls share the active
 * scan promise, each pass re-reads the last `rollbackWindow` heights (default `k = 5`)
 * plus any new heights at most once per pass, and `recordRealBlock` replaces an entry
 * whenever a height's block hash changes after a rollback.
 */
export function createBlockSyncer(options: {
  indexerBase: string;
  simulator: PoolSimulator;
  isStopped?: () => boolean;
  fetchImpl?: typeof fetch;
  rollbackWindow?: number;
  onTip?: (height: number | null, hash?: string) => void;
}): {
  sync: () => Promise<void>;
  state: () => BlockSyncState;
} {
  const base = options.indexerBase.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const isStopped = options.isStopped ?? (() => false);
  const rollbackWindow = Math.max(0, Math.floor(options.rollbackWindow ?? DEVNET_ROLLBACK_WINDOW_BLOCKS));

  let currentEpoch = 0;
  let epochSlot = 0;
  let slotTimeMs = Date.now();
  let lastScannedHeight = 0;
  let syncing: Promise<void> | undefined;

  async function scan(): Promise<void> {
    try {
      const latest = await fetchImpl(`${base}/blocks/latest`, {
        signal: AbortSignal.timeout(5_000),
      }).then((res) => res.ok ? res.json() as Promise<LatestBlockRaw> : null).catch(() => null);
      const height = latest?.height;
      if (!latest || typeof height !== "number" || !Number.isSafeInteger(height) || height <= 0) {
        options.onTip?.(null);
        return;
      }
      options.onTip?.(height, latest.hash);
      if (typeof latest.epoch === "number") currentEpoch = latest.epoch;
      if (typeof latest.epoch_slot === "number") epochSlot = latest.epoch_slot;
      if (typeof latest.time === "number" && latest.time > 0) {
        slotTimeMs = latest.time * 1000;
      }

      if (height < lastScannedHeight) {
        options.simulator.retractBlocksAbove(height);
        lastScannedHeight = height;
      }

      // On first sync, scan from block 1 so real producer blocks are counted from genesis.
      // On subsequent passes, re-read the last `rollbackWindow` heights up to `height`
      // plus any new heights — each height is fetched at most once per pass.
      const from =
        lastScannedHeight === 0
          ? 1
          : rollbackWindow > 0
            ? Math.max(1, lastScannedHeight - rollbackWindow + 1)
            : lastScannedHeight + 1;
      for (let h = from; h <= height && !isStopped(); h++) {
        const res = await fetchImpl(`${base}/blocks/${h}`, {
          signal: AbortSignal.timeout(3_000),
        });
        if (!res.ok) break;
        const b = (await res.json()) as LatestBlockRaw;
        if (typeof b.slot_leader === "string" && typeof b.epoch === "number") {
          options.simulator.recordRealBlock(b.slot_leader, b.epoch, h, b.hash);
        }
        if (h > lastScannedHeight) lastScannedHeight = h;
      }
    } catch {
      // Transient indexer hiccup; retry on next tick.
    }
  }

  return {
    sync: () =>
      (syncing ??= scan().finally(() => {
        syncing = undefined;
      })),
    state: () => ({ currentEpoch, epochSlot, slotTimeMs, lastScannedHeight }),
  };
}

export async function startDevnetService(options: DevnetServiceOptions): Promise<{
  server: Server;
  url: string;
  simulator: PoolSimulator;
  runOperatorPass: () => Promise<void>;
  stop: () => Promise<void>;
}> {
  if (options.env.provider.kind !== "yaci") {
    throw new Error(
      "devnet-service only runs against a local Yaci devnet (INDEXER_URL must be set).",
    );
  }

  const runDir = resolve(options.runDir);
  const configPath = resolve(runDir, "config.json");
  const keysPath = resolve(runDir, "keys.json");
  if (!existsSync(configPath) || !existsSync(keysPath)) {
    throw new Error(
      `Devnet setup files missing in ${runDir}. Run devnet-setup first.`,
    );
  }

  const config = JSON.parse(readFileSync(configPath, "utf-8")) as DevnetPublicConfig;
  const keys = JSON.parse(readFileSync(keysPath, "utf-8")) as DevnetRunKeys;
  const indexerBase = options.env.provider.url.replace(/\/+$/, "");
  const adminBase = (options.env.provider.adminUrl ?? "http://localhost:10000").replace(/\/+$/, "");

  const provider = createProvider(options.env.provider);
  if (!(provider instanceof YaciProvider)) {
    throw new Error("Expected YaciProvider for devnet-service");
  }
  const network = await resolveNetwork(options.env, provider);

  const operatorWallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: keys.operatorMnemonic },
  });
  await operatorWallet.init();

  const simulator = new PoolSimulator(config.pools, config.seed);
  const cooldownEpochs = config.cooldownEpochs ?? DEVNET_COOLDOWN_EPOCHS;
  const settingsRef = settingsRefFor(config.deployment, 0);
  const metadataSource = createMetadataLabelSource(options.env.provider);
  const minStakeLovelace = options.minStakeLovelace ?? DEFAULT_MIN_STAKE_LOVELACE;
  const intervalMs = Math.max(5, options.intervalSec ?? 15) * 1_000;
  const operatorPassStaleMs = options.operatorPassStaleMs ?? OPERATOR_PASS_STALE_MS;
  const topupTimeoutMs = options.topupTimeoutMs ?? DEFAULT_TOPUP_TIMEOUT_MS;

  let stopped = false;
  let topupQueue: Promise<void> = Promise.resolve();

  const topologyPath = resolve(runDir, "producers-topology.json");
  let topologyMeta: ProducersTopologyMeta | null = null;
  if (existsSync(topologyPath)) {
    try {
      topologyMeta = JSON.parse(readFileSync(topologyPath, "utf-8")) as ProducersTopologyMeta;
    } catch {
      topologyMeta = null;
    }
  }

  const indexer = createIndexerMonitor(undefined, undefined, options.chainVerified, Boolean(topologyMeta));
  const blockSyncer = createBlockSyncer({
    onTip: indexer.store,
    indexerBase,
    simulator,
    isStopped: () => stopped,
  });
  const syncBlocks = () => blockSyncer.sync();

  await syncBlocks();

  const inMemoryPoolSource: PoolSource = {
    async fetchPools(poolIds: string[]) {
      const snap = simulator.snapshot(blockSyncer.state().currentEpoch);
      const byId = new Map(snap.map((p) => [p.id, PoolSimulator.toPoolMetrics(p)]));
      return poolIds.map((id) => {
        const found = simulator.findPool(id);
        const metrics = found ? byId.get(found.id) : undefined;
        if (!metrics) throw new Error(`Unknown pool id: ${id}`);
        return metrics;
      });
    },
  };

  let passStartedAt = 0; // 0: no pass is running
  async function runOneOperatorPass(): Promise<void> {
    if (stopped) return;
    if (passStartedAt !== 0) {
      const ageMs = Date.now() - passStartedAt;
      if (ageMs < operatorPassStaleMs) return; // the previous pass is still at work
      console.warn(
        `[operator] a pass has not come back after ${Math.round(ageMs / 1000)}s; starting a new one`,
      );
    }
    const startedAt = (passStartedAt = Date.now());
    try {
      await syncBlocks();
      const { currentEpoch } = blockSyncer.state();
      const entries = await fetchVigilMetadataEntries(metadataSource);
      const accounts = await discoverAccounts({
        provider,
        source: metadataSource,
        settingsRef,
        networkId: 0,
        entries,
        onStatusError: (rewardAddress, err) => {
          const msg = formatProviderError(err, options.env.provider).message;
          console.warn(`[operator] could not read ${rewardAddress.slice(0, 18)}…: ${msg}`);
        },
      });
      if (accounts.length === 0) return;

      const report = await runOperatorPass({
        provider,
        wallet: operatorWallet,
        network,
        deployment: config.deployment,
        poolSource: inMemoryPoolSource,
        accounts,
        admission: {
          treasury: config.deployment.treasury,
          minFeeBps: config.deployment.feeBps,
          minStakeLovelace,
        },
        // Hard moves (stopped, retiring, saturated) never wait for cool-down; devnet
        // shortens return-driven cool-down so short-epoch sessions stay responsive.
        thresholds: { cooldownEpochs },
        currentEpoch,
        metadataSource,
        confirmTimeoutMs: 45_000,
        waitOptions: { intervalMs: 1_500 },
        formatError: (err) => formatProviderError(err, options.env.provider).message,
      });

      if (report.status !== "ok") {
        console.log(`[operator] pass skipped: ${report.status}`);
        return;
      }

      const tickerFor = (id: string | null) =>
        (id ? simulator.findPool(id)?.ticker : undefined) ?? id ?? "(none)";

      for (const a of report.accounts) {
        if (a.error) {
          console.log(`[operator] ${a.rewardAddress.slice(0, 18)}… ERROR: ${a.error}`);
        } else if (a.skipped) {
          console.log(`[operator] ${a.rewardAddress.slice(0, 18)}… skipped (${a.skipped})`);
        } else if (a.decision?.action === "move" && a.txHash) {
          const from = tickerFor(a.poolBefore);
          const to = tickerFor(a.decision.poolId);
          console.log(
            `[operator] epoch ${currentEpoch}: moved ${a.rewardAddress.slice(0, 18)}… ` +
              `${from} -> ${to} (${a.decision.reason.code}) tx=${a.txHash}`,
          );
        } else if (a.decision) {
          console.log(
            `[operator] epoch ${currentEpoch}: ${a.rewardAddress.slice(0, 18)}… ` +
              `${formatDecision(a.decision)}`,
          );
        }
      }
    } catch (err) {
      const msg = formatProviderError(err, options.env.provider).message;
      console.error(`[operator] pass failed: ${msg}`);
    } finally {
      if (passStartedAt === startedAt) passStartedAt = 0;
    }
  }

  const syncTimer = setInterval(() => {
    void syncBlocks();
  }, 5_000);
  syncTimer.unref();

  const opTimer = setInterval(() => {
    void runOneOperatorPass();
  }, intervalMs);
  opTimer.unref();

  let tipCheckRunning = false;
  async function checkNodeTipLag(): Promise<void> {
    if (stopped || tipCheckRunning || !topologyMeta) return;
    tipCheckRunning = true;
    try {
      const meta = topologyMeta;
      const [node1Block, ...producerBlocks] = await Promise.all([
        querySocketTipBlock(meta, meta.node1Socket),
        ...meta.producers.map((p) => querySocketTipBlock(meta, p.socketPath)),
      ]);
      if (stopped) return;
      indexer.node(node1Block);
      const validProducerBlocks = producerBlocks.filter((b): b is number => b !== null);
      if (node1Block === null || validProducerBlocks.length === 0) return;
      const maxProducerBlock = Math.max(...validProducerBlocks);
      const lag = maxProducerBlock - node1Block;
      if (lag > TIP_LAG_WARN_BLOCKS) {
        const detail = meta.producers
          .map((p, idx) => `${p.ticker}=${producerBlocks[idx] ?? "?"}`)
          .join(", ");
        console.warn(
          `[devnet-service] node-1 tip (${node1Block}) fell ${lag} blocks behind producers (${detail})`,
        );
      }
    } finally {
      tipCheckRunning = false;
    }
  }

  const tipTimer = topologyMeta
    ? setInterval(() => {
        void checkNodeTipLag();
      }, 30_000)
    : null;
  tipTimer?.unref();

  const server = createServer(async (req, res) => {
    const rawUrl = req.url ?? "/";
    const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
    const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";
    const { currentEpoch, epochSlot, slotTimeMs } = blockSyncer.state();

    try {
      if (req.method === "GET" && pathname === "/health") {
        sendJson(res, 200, {
          ok: true, // Service liveness; the Store is monitored independently.
          indexer: indexer.status(),
          epoch: currentEpoch,
          epochSlot,
          epochLengthSec: config.epochLengthSec,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/config") {
        sendJson(res, 200, {
          ...config,
          cooldownEpochs,
          currentEpoch,
          epochSlot,
          slotTimeMs,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/pools") {
        const payload: SimulatorPoolsResponse = {
          epoch: currentEpoch,
          epochSlot,
          epochLengthSec: config.epochLengthSec,
          simulated: true,
          pools: simulator.snapshot(currentEpoch),
        };
        sendJson(res, 200, payload);
        return;
      }

      const stateMatch = /^\/pools\/([^/]+)\/state$/.exec(pathname);
      if (req.method === "POST" && stateMatch) {
        const poolRef = decodeURIComponent(stateMatch[1]!);
        const body = (await readJsonBody(req)) as { state?: unknown };
        if (!isSimPoolState(body?.state)) {
          sendJson(res, 400, {
            error: "Expected JSON body { state: 'healthy' | 'saturated' | 'retiring' | 'stopped' }",
          });
          return;
        }
        const pool = simulator.setState(poolRef, body.state);
        console.log(`[simulator] ${pool.ticker} (${pool.id.slice(0, 14)}…) -> ${body.state}`);
        const snapshot = simulator.metricsFor(pool, currentEpoch);
        sendJson(res, 200, { ok: true, pool: snapshot });
        return;
      }

      if (req.method === "POST" && pathname === "/topup") {
        const body = (await readJsonBody(req)) as { address?: unknown; ada?: unknown };
        const address = typeof body?.address === "string" ? body.address.trim() : "";
        const ada = Number(body?.ada ?? 10_000);
        if (!address.startsWith("addr_test1") || !Number.isFinite(ada) || ada < 1 || ada > MAX_TOPUP_ADA) {
          sendJson(res, 400, {
            error: `Expected testnet address and ada between 1 and ${MAX_TOPUP_ADA}`,
          });
          return;
        }
        // Serialize faucet calls because Yaci's devnet faucet spends a single UTxO chain.
        const runTopup = async (): Promise<
          { ok: true } | { ok: false; status: number; text: string }
        > => {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const topupRes = await fetch(`${adminBase}/local-cluster/api/addresses/topup`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ address, adaAmount: Math.round(ada) }),
                signal: AbortSignal.timeout(topupTimeoutMs),
              });
              if (topupRes.ok) return { ok: true };
              const text = await topupRes.text().catch(() => "");
              // Retry once on a 5xx; if the faucet already sent the first top-up, a second test-ADA top-up is harmless.
              if (topupRes.status >= 500 && attempt === 0 && !stopped) {
                await new Promise((r) => setTimeout(r, TOPUP_RETRY_DELAY_MS));
                continue;
              }
              return { ok: false, status: topupRes.status, text };
            } catch (err) {
              const isTimeout = err instanceof Error && err.name === "TimeoutError";
              const text = err instanceof Error ? err.message : String(err);
              return { ok: false, status: isTimeout ? 504 : 502, text };
            }
          }
          return { ok: false, status: 502, text: "faucet unavailable" };
        };
        const prev = topupQueue;
        let release!: () => void;
        topupQueue = new Promise<void>((r) => {
          release = r;
        });
        await prev;
        let result: Awaited<ReturnType<typeof runTopup>>;
        try {
          result = await runTopup();
        } finally {
          release();
        }
        if (!result.ok) {
          const httpStatus = result.status === 504 ? 504 : 502;
          const detail = (result.text || "faucet unavailable").replace(/\s+/g, " ").trim().slice(0, 200);
          console.error(
            `[devnet] topup failed for ${address.slice(0, 20)}… (HTTP ${result.status}): ${detail}`,
          );
          sendJson(res, httpStatus, {
            error: `Devnet faucet failed (${result.status}): ${result.text}`,
          });
          return;
        }
        console.log(`[devnet] topped up ${address.slice(0, 20)}… with ${Math.round(ada)} test ADA`);
        sendJson(res, 200, { ok: true, address, ada: Math.round(ada) });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.startsWith("Unknown devnet pool") ? 404 : 400;
      sendJson(res, status, { error: message });
    }
  });

  const host = "127.0.0.1";
  const port = options.port ?? 8787;
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;
  console.log(
    `[devnet-service] Listening on ${url} (operator every ${Math.round(intervalMs / 1000)}s, ` +
      `epoch ${blockSyncer.state().currentEpoch}, ${config.epochLengthSec}s epochs)`,
  );

  // Run an initial operator pass shortly after start.
  setTimeout(() => {
    void runOneOperatorPass();
  }, 3_000).unref();

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(syncTimer);
    clearInterval(opTimer);
    if (tipTimer) clearInterval(tipTimer);
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  };

  return { server, url, simulator, runOperatorPass: runOneOperatorPass, stop };
}

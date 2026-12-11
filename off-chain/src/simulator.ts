import { canonicalPoolId, type PoolEpochMetrics, type PoolMetrics } from "./optimizer.js";

// Seeded deterministic pool simulator for a local Yaci devnet.
// No Node-only imports; safe in both Node and browser bundles.

export const DEFAULT_DEVNET_SEED = "vigil-devnet-2026";
/** Shorter cool-down on the local devnet so return-driven moves fit a short session. */
export const DEVNET_COOLDOWN_EPOCHS = 1;

export type SimPoolState = "healthy" | "saturated" | "retiring" | "stopped";

export const SIM_POOL_STATES: readonly SimPoolState[] = [
  "healthy",
  "saturated",
  "retiring",
  "stopped",
];

export function isSimPoolState(value: unknown): value is SimPoolState {
  return typeof value === "string" && (SIM_POOL_STATES as readonly string[]).includes(value);
}

/** Tickers of the 4 real block-producing pools on the devnet (ascending margin). */
export const PRODUCING_POOL_TICKERS = ["NORTH", "TIDE", "REEF", "GULL"] as const;

/** Tickers of the 28 registered pools without nodes, in fixed order. */
export const SIMULATED_POOL_TICKERS = [
  "KELP",
  "HELM",
  "KEEL",
  "MAST",
  "BUOY",
  "COVE",
  "DUNE",
  "FJORD",
  "WAVE",
  "SALT",
  "PIER",
  "MOOR",
  "STERN",
  "BRINE",
  "CORAL",
  "DELTA",
  "EBB",
  "FOAM",
  "GALE",
  "ISLE",
  "JETTY",
  "KNOT",
  "MIST",
  "OAR",
  "PORT",
  "QUAY",
  "SAIL",
  "WHARF",
] as const;

export const DEVNET_POOL_NAMES: Record<string, string> = {
  NORTH: "North Star Pool",
  TIDE: "Tide Pool",
  REEF: "Reef Pool",
  GULL: "Gull Pool",
  KELP: "Kelp Staking",
  HELM: "Helm Pool",
  KEEL: "Keel Stake",
  MAST: "Mast Pool",
  BUOY: "Buoy Staking",
  COVE: "Cove Pool",
  DUNE: "Dune Staking",
  FJORD: "Fjord Pool",
  WAVE: "Wave Stake",
  SALT: "Salt Pool",
  PIER: "Pier Staking",
  MOOR: "Moor Pool",
  STERN: "Stern Stake",
  BRINE: "Brine Pool",
  CORAL: "Coral Staking",
  DELTA: "Delta Pool",
  EBB: "Ebb Stake",
  FOAM: "Foam Pool",
  GALE: "Gale Staking",
  ISLE: "Isle Pool",
  JETTY: "Jetty Stake",
  KNOT: "Knot Pool",
  MIST: "Mist Staking",
  OAR: "Oar Pool",
  PORT: "Port Stake",
  QUAY: "Quay Pool",
  SAIL: "Sail Staking",
  WHARF: "Wharf Pool",
};

/**
 * Group layout across the 32 devnet pools:
 * - core (16): KELP first, then all 4 producing pools (NORTH, TIDE, REEF, GULL), then 11 simulated.
 * - solo (8):  HELM first, then NORTH and TIDE, then 5 simulated.
 * - green (8): KEEL first, then REEF and GULL, then 5 simulated.
 * Remaining 4 (PORT, QUAY, SAIL, WHARF) are registered on chain and served by the simulator.
 */
export const DEVNET_GROUP_TICKERS: Record<string, readonly string[]> = {
  core: [
    "KELP",
    "NORTH",
    "TIDE",
    "REEF",
    "GULL",
    "MAST",
    "BUOY",
    "COVE",
    "DUNE",
    "FJORD",
    "WAVE",
    "SALT",
    "PIER",
    "MOOR",
    "STERN",
    "BRINE",
  ],
  solo: ["HELM", "NORTH", "TIDE", "CORAL", "DELTA", "EBB", "FOAM", "GALE"],
  green: ["KEEL", "REEF", "GULL", "ISLE", "JETTY", "KNOT", "MIST", "OAR"],
};

const LEAD_SIMULATED_TICKERS = new Set(["KELP", "HELM", "KEEL"]);

/** Base annualised delegator return for each producing pool (strictly margin-ordered). */
const PRODUCING_BASE_RETURN: Record<string, number> = {
  NORTH: 0.0342,
  TIDE: 0.033,
  REEF: 0.0315,
  GULL: 0.029,
};

export type DevnetPoolRecord = {
  /** Bech32 `pool1...` id. */
  id: string;
  /** 56-char lowercase hex pool key hash. */
  hash: string;
  ticker: string;
  name: string;
  /** True for the 4 pools backed by a real block-producing cardano-node. */
  producing: boolean;
  margin: number;
  /** Fixed cost per epoch in lovelace (string for JSON). */
  fixedCost: string;
  /** Declared pledge in lovelace (string for JSON). */
  pledge: string;
};

export type SerializedSimPool = {
  id: string;
  hash: string;
  ticker: string;
  name: string;
  producing: boolean;
  simState: SimPoolState;
  retired: boolean;
  retiringEpoch: number | null;
  saturation: number;
  margin: number;
  fixedCost: string;
  pledge: string;
  pledgeMet: boolean;
  recent: PoolEpochMetrics[];
};

export type SimulatorPoolsResponse = {
  epoch: number;
  epochSlot?: number;
  epochLengthSec?: number;
  simulated: true;
  pools: SerializedSimPool[];
};

export type DevnetRebalanceExUnits = {
  group: string;
  poolCount: number;
  mem: number;
  steps: number;
  maxTxExMem: number;
  maxTxExSteps: number;
};

export type DevnetPublicConfig = {
  network: "preprod" | "preview" | "mainnet";
  isDevnet: true;
  epochLengthSec: number;
  slotLengthSec: number;
  cooldownEpochs?: number;
  seed: string;
  deployment: {
    seedUtxo: { txHash: string; outputIndex: number };
    authKeyHash: string;
    applyDelay: number;
    network: "preprod" | "preview" | "mainnet";
    treasury: string;
    feeBps: number;
  };
  settingsPolicy: string;
  settingsAddress: string;
  operatorKeyHash: string;
  groups: Record<string, string[]>;
  pools: DevnetPoolRecord[];
  rebalanceExUnits?: DevnetRebalanceExUnits;
  currentEpoch?: number;
  epochSlot?: number;
  slotTimeMs?: number;
};

// Deterministic FNV-1a 32-bit hash -> mulberry32 PRNG.
function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function roundTo(v: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

/** Deterministic base registration parameters for a simulated pool ticker and seed. */
export function seededSimulatedPoolParams(
  ticker: string,
  seed = DEFAULT_DEVNET_SEED,
): { margin: number; fixedCost: bigint; pledge: bigint } {
  const rand = mulberry32(hashSeed(`${seed}:reg:${ticker}`));
  if (LEAD_SIMULATED_TICKERS.has(ticker)) {
    return {
      margin: 0.015,
      fixedCost: 170_000_000n,
      pledge: 250_000_000_000n,
    };
  }
  const marginBps = 100 + Math.floor(rand() * 35) * 10; // 1.0% .. 4.4%
  const fixedAda = rand() < 0.5 ? 170n : 340n;
  const pledgeK = BigInt(50 + Math.floor(rand() * 45) * 10); // 50K .. 490K ADA
  return {
    margin: marginBps / 10_000,
    fixedCost: fixedAda * 1_000_000n,
    pledge: pledgeK * 1_000_000_000n,
  };
}

type PoolBaseStats = {
  baseSaturation: number;
  baseReturn: number;
  baseBlocks: number;
  returnDriftCap: number;
};

function baseStatsFor(pool: DevnetPoolRecord, seed: string): PoolBaseStats {
  const rand = mulberry32(hashSeed(`${seed}:base:${pool.ticker}`));
  if (LEAD_SIMULATED_TICKERS.has(pool.ticker)) {
    return {
      baseSaturation: roundTo(0.32 + rand() * 0.24, 4), // 32% .. 56%
      baseReturn: 0.0352,
      baseBlocks: 24 + Math.floor(rand() * 14),
      returnDriftCap: 0.00025,
    };
  }
  if (pool.producing) {
    return {
      baseSaturation: roundTo(0.22 + rand() * 0.36, 4), // 22% .. 58%
      baseReturn: PRODUCING_BASE_RETURN[pool.ticker] ?? 0.03,
      baseBlocks: 6 + Math.floor(rand() * 4),
      returnDriftCap: 0.0002,
    };
  }
  // Remaining 25 simulated pools: always strictly below GULL (0.0290 - 0.0002 = 0.0288).
  return {
    baseSaturation: roundTo(0.08 + rand() * 0.72, 4), // 8% .. 80%
    baseReturn: roundTo(0.0215 + rand() * 0.006, 5), // 2.15% .. 2.75%
    baseBlocks: 10 + Math.floor(rand() * 34),
    returnDriftCap: 0.0003,
  };
}

function epochNoise(seed: string, ticker: string, epoch: number, channel: string): number {
  const rand = mulberry32(hashSeed(`${seed}:${channel}:${ticker}:${epoch}`));
  return rand() * 2 - 1; // [-1, 1)
}

export class PoolSimulator {
  readonly seed: string;
  private readonly pools: DevnetPoolRecord[];
  private readonly byId = new Map<string, DevnetPoolRecord>();
  private readonly byHash = new Map<string, DevnetPoolRecord>();
  private readonly byTicker = new Map<string, DevnetPoolRecord>();
  private readonly baseById = new Map<string, PoolBaseStats>();
  private readonly states = new Map<string, SimPoolState>();
  // Real block counts from Yaci Store for producing pools: poolHash -> (epoch -> blocks).
  private readonly realBlocks = new Map<string, Map<number, number>>();
  // Recorded block per height so re-scans never double-count and rollbacks replace
  // the previous pool/epoch entry when the block hash at a height changes.
  private readonly blocksByHeight = new Map<
    number,
    { blockHash: string | null; poolHash: string | null; epoch: number }
  >();

  constructor(pools: readonly DevnetPoolRecord[], seed = DEFAULT_DEVNET_SEED) {
    this.seed = seed;
    this.pools = pools.map((p) => {
      const id = canonicalPoolId(p.id);
      const hash = p.hash.toLowerCase();
      return { ...p, id, hash };
    });
    for (const p of this.pools) {
      this.byId.set(p.id, p);
      this.byHash.set(p.hash, p);
      this.byTicker.set(p.ticker.toUpperCase(), p);
      this.baseById.set(p.id, baseStatsFor(p, seed));
      this.states.set(p.id, "healthy");
    }
  }

  /** Resolve a pool by bech32 id, hex hash, or ticker. */
  findPool(ref: string): DevnetPoolRecord | undefined {
    const trimmed = ref.trim();
    if (!trimmed) return undefined;
    const byTicker = this.byTicker.get(trimmed.toUpperCase());
    if (byTicker) return byTicker;
    const byHash = this.byHash.get(trimmed.toLowerCase());
    if (byHash) return byHash;
    try {
      return this.byId.get(canonicalPoolId(trimmed));
    } catch {
      return undefined;
    }
  }

  getState(ref: string): SimPoolState {
    const pool = this.findPool(ref);
    if (!pool) throw new Error(`Unknown devnet pool: ${ref}`);
    return this.states.get(pool.id) ?? "healthy";
  }

  setState(ref: string, state: SimPoolState): DevnetPoolRecord {
    if (!isSimPoolState(state)) {
      throw new Error(
        `Invalid pool state "${String(state)}" (expected one of: ${SIM_POOL_STATES.join(", ")})`,
      );
    }
    const pool = this.findPool(ref);
    if (!pool) throw new Error(`Unknown devnet pool: ${ref}`);
    this.states.set(pool.id, state);
    return pool;
  }

  private adjustRealBlockCount(poolHash: string, epoch: number, delta: 1 | -1): void {
    let perEpoch = this.realBlocks.get(poolHash);
    if (!perEpoch) {
      if (delta < 0) return;
      perEpoch = new Map();
      this.realBlocks.set(poolHash, perEpoch);
    }
    const next = (perEpoch.get(epoch) ?? 0) + delta;
    if (next <= 0) {
      perEpoch.delete(epoch);
    } else {
      perEpoch.set(epoch, next);
    }
  }

  /**
   * Record a real block forged on chain by `slotLeaderHash` in `epoch`.
   * When `height` is supplied, each height is counted once; if `blockHash` is also
   * supplied and differs from the previously recorded hash at `height`, the prior
   * block's count is replaced (handling chain rollbacks).
   */
  recordRealBlock(
    slotLeaderHash: string,
    epoch: number,
    height?: number,
    blockHash?: string,
  ): void {
    if (!Number.isInteger(epoch) || epoch < 0) return;
    const leader = slotLeaderHash.trim().toLowerCase();
    const pool = this.byHash.get(leader);
    const nextPoolHash = pool && pool.producing ? leader : null;

    if (height !== undefined) {
      if (!Number.isInteger(height) || height < 0) return;
      const nextBlockHash =
        typeof blockHash === "string" && blockHash.trim() ? blockHash.trim().toLowerCase() : null;
      const prev = this.blocksByHeight.get(height);
      if (prev) {
        if (nextBlockHash === null || prev.blockHash === nextBlockHash) return;
        if (prev.poolHash !== null) {
          this.adjustRealBlockCount(prev.poolHash, prev.epoch, -1);
        }
      }
      this.blocksByHeight.set(height, {
        blockHash: nextBlockHash,
        poolHash: nextPoolHash,
        epoch,
      });
      if (nextPoolHash !== null) {
        this.adjustRealBlockCount(nextPoolHash, epoch, 1);
      }
      return;
    }

    if (nextPoolHash !== null) {
      this.adjustRealBlockCount(nextPoolHash, epoch, 1);
    }
  }

  /** Remove any recorded blocks above `maxHeight` after a rollback shortened the tip. */
  retractBlocksAbove(maxHeight: number): void {
    if (!Number.isInteger(maxHeight) || maxHeight < 0) return;
    for (const [h, entry] of this.blocksByHeight.entries()) {
      if (h > maxHeight) {
        if (entry.poolHash !== null) {
          this.adjustRealBlockCount(entry.poolHash, entry.epoch, -1);
        }
        this.blocksByHeight.delete(h);
      }
    }
  }

  /** Produce `PoolMetrics` for one pool at `currentEpoch` (for the last `recentEpochs` completed epochs). */
  metricsFor(pool: DevnetPoolRecord, currentEpoch: number, recentEpochs = 5): SerializedSimPool {
    const base = this.baseById.get(pool.id)!;
    const state = this.states.get(pool.id) ?? "healthy";

    const satDrift = epochNoise(this.seed, pool.ticker, currentEpoch, "sat") * 0.02;
    const saturation =
      state === "saturated"
        ? 0.96
        : roundTo(clamp(base.baseSaturation + satDrift, 0.05, 0.85), 4);

    const retiringEpoch = state === "retiring" ? currentEpoch + 2 : null;

    const realMap = pool.producing ? this.realBlocks.get(pool.hash) : undefined;

    const recent: PoolEpochMetrics[] = [];
    for (let i = 0; i < recentEpochs; i++) {
      const ep = currentEpoch - 1 - i;
      if (ep < 0) break;

      const retDrift = epochNoise(this.seed, pool.ticker, ep, "ret") * base.returnDriftCap;
      const delegatorReturn = roundTo(Math.max(0.001, base.baseReturn + retDrift), 6);

      let blocks: number;
      if (state === "stopped" && i < 2) {
        blocks = 0;
      } else if (pool.producing) {
        // Real block count observed on chain from Yaci Store (0 until forged).
        blocks = realMap?.get(ep) ?? 0;
      } else {
        const blkJitter = Math.round(epochNoise(this.seed, pool.ticker, ep, "blk") * 3);
        blocks = Math.max(1, base.baseBlocks + blkJitter);
      }

      recent.push({ epoch: ep, blocks, delegatorReturn });
    }

    return {
      id: pool.id,
      hash: pool.hash,
      ticker: pool.ticker,
      name: pool.name,
      producing: pool.producing,
      simState: state,
      retired: false,
      retiringEpoch,
      saturation,
      margin: pool.margin,
      fixedCost: pool.fixedCost,
      pledge: pool.pledge,
      pledgeMet: true,
      recent,
    };
  }

  /** Snapshot all pools at `currentEpoch`. */
  snapshot(currentEpoch: number, recentEpochs = 5): SerializedSimPool[] {
    return this.pools.map((p) => this.metricsFor(p, currentEpoch, recentEpochs));
  }

  /** Convert a serialized simulator entry to `PoolMetrics` for the optimizer. */
  static toPoolMetrics(row: SerializedSimPool): PoolMetrics {
    return {
      id: canonicalPoolId(row.id),
      ticker: row.ticker,
      name: row.name,
      retired: row.retired,
      retiringEpoch: row.retiringEpoch,
      saturation: row.saturation,
      margin: row.margin,
      fixedCost: BigInt(row.fixedCost),
      pledge: BigInt(row.pledge),
      pledgeMet: row.pledgeMet,
      recent: row.recent,
    };
  }
}

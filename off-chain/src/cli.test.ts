import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MeshWallet } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeCliError, formatRewardTxError, runCli } from "./cli.js";
import blockfrostFixture from "./fixtures/blockfrost-pools.json" with { type: "json" };
import koiosFixture from "./fixtures/koios-pools.json" with { type: "json" };

const APEX_ID = "pool107k26e3wrqxwghju2py40ngngx2qcu48ppeg7lk0cm35jl2aenx";
const RETIRING_ID = "pool19h8ak9gu37rgsdvmy5srf2v84km749fwalg4vts050tt6quzd9t";

const ENV_KEYS = [
  "CARDANO_NETWORK",
  "INDEXER_URL",
  "YACI_ADMIN_URL",
  "BLOCKFROST_PROJECT_ID",
  "BLOCKFROST_URL",
  "KOIOS_URL",
  "KOIOS_TOKEN",
  "DEMETER_API_KEY",
  "MNEMONIC",
  "VIGIL_TREASURY",
] as const;

const TEST_TREASURY =
  "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";

it("executes the CLI from a symlinked checkout", () => {
  const dir = mkdtempSync(join(tmpdir(), "vigil-cli-link-"));
  try {
    symlinkSync(import.meta.dirname, join(dir, "src"), "dir");
    const result = spawnSync(process.execPath, ["--import", "tsx", join(dir, "src", "cli.ts"), "unknown"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unknown command "unknown"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("CLI wiring: pools and unreachable providers", () => {
  const savedEnv = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);

  function setEnv(vars: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
    for (const key of ENV_KEYS) delete process.env[key];
    for (const [key, val] of Object.entries(vars)) {
      if (val !== undefined) process.env[key] = val;
    }
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of ENV_KEYS) {
      const orig = savedEnv.get(key);
      if (orig === undefined) delete process.env[key];
      else process.env[key] = orig;
    }
  });

  it("ranks pools end-to-end through `pools --pools ...` against Koios and Blockfrost endpoints", async () => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");

      if (url.pathname === "/koios/pool_info") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const { _pool_bech32_ids } = JSON.parse(body) as { _pool_bech32_ids: string[] };
        const rows = koiosFixture.pool_info.filter((r) =>
          _pool_bech32_ids.includes(r.pool_id_bech32),
        );
        res.end(JSON.stringify(rows));
        return;
      }
      if (url.pathname === "/koios/pool_history") {
        const id = url.searchParams.get("_pool_bech32") ?? "";
        const rows = (koiosFixture.pool_history as Record<string, unknown[]>)[id] ?? [];
        res.end(JSON.stringify(rows.slice(0, Number(url.searchParams.get("limit") ?? "5"))));
        return;
      }
      if (url.pathname === "/bf/pools/retiring") {
        res.end(JSON.stringify(blockfrostFixture.retiring));
        return;
      }
      const hist = /^\/bf\/pools\/([^/]+)\/history$/.exec(url.pathname);
      if (hist) {
        const rows = (blockfrostFixture.history as Record<string, unknown[]>)[hist[1]!];
        res.statusCode = rows ? 200 : 404;
        res.end(JSON.stringify(rows ?? { error: "Not Found" }));
        return;
      }
      const meta = /^\/bf\/pools\/([^/]+)\/metadata$/.exec(url.pathname);
      if (meta) {
        const row = (blockfrostFixture.metadata as Record<string, unknown>)[meta[1]!];
        res.statusCode = row ? 200 : 404;
        res.end(JSON.stringify(row ?? { error: "Not Found" }));
        return;
      }
      const pool = /^\/bf\/pools\/([^/]+)$/.exec(url.pathname);
      if (pool) {
        const row = (blockfrostFixture.pools as Record<string, unknown>)[pool[1]!];
        res.statusCode = row ? 200 : 404;
        res.end(JSON.stringify(row ?? { error: "Not Found" }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not Found" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const koiosLines: string[] = [];
      vi.spyOn(console, "log").mockImplementation((msg) => koiosLines.push(String(msg)));
      setEnv({ CARDANO_NETWORK: "preprod", KOIOS_URL: `http://127.0.0.1:${port}/koios` });
      await runCli(["pools", "--pools", `${RETIRING_ID},${APEX_ID}`]);

      const koiosOut = koiosLines.join("\n");
      expect(koiosOut).toContain("[koios / preprod]");
      expect(koiosOut).toContain("1. APEX (Apex Cardano Pool)");
      expect(koiosOut).toContain("status: eligible");
      expect(koiosOut).toContain("2. (no ticker)");
      expect(koiosOut).toContain("ineligible: retiring at epoch 331");

      const bfLines: string[] = [];
      vi.spyOn(console, "log").mockImplementation((msg) => bfLines.push(String(msg)));
      setEnv({ CARDANO_NETWORK: "preprod", BLOCKFROST_URL: `http://127.0.0.1:${port}/bf` });
      await runCli(["pools", "--pools", `${APEX_ID},${RETIRING_ID}`]);

      const bfOut = bfLines.join("\n");
      expect(bfOut).toContain("[blockfrost-url / preprod]");
      expect(bfOut).toContain("1. APEX (Apex Cardano Pool)");
      expect(bfOut).toContain("ineligible: retiring at epoch 331");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("prints a clear message for `pools` on a Yaci devnet and rejects bad `pools` arguments", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg) => lines.push(String(msg)));
    setEnv({ CARDANO_NETWORK: "preview", INDEXER_URL: "http://127.0.0.1:8080/api/v1" });
    await runCli(["pools", "core"]);
    expect(lines.join("\n")).toContain("Yaci DevKit (Yaci Store) does not expose stake-pool metrics");

    await expect(runCli(["pools"])).rejects.toThrow(/usage: pools/);
    await expect(runCli(["pools", "core", "--pools", APEX_ID])).rejects.toThrow(/usage: pools/);
  });

  it("reports unreachable providers cleanly by kind without leaking URLs, and `operator --every` outlives a failed pass", async () => {
    const secretUrl = "http://127.0.0.1:1/secret-key-token-999";
    setEnv({ CARDANO_NETWORK: "preprod", BLOCKFROST_URL: secretUrl });

    await expect(
      runCli(["provider-check", "stake_test1urqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqk9538s"]),
    ).rejects.toThrow(/^Could not reach blockfrost-url provider\.$/);

    await expect(runCli(["pools", "--pools", APEX_ID])).rejects.toThrow(
      /^Could not reach blockfrost-url provider\.$/,
    );

    setEnv({ CARDANO_NETWORK: "preprod", KOIOS_URL: secretUrl });
    await expect(runCli(["pools", "--pools", APEX_ID])).rejects.toThrow(
      /^Could not reach koios provider\.$/,
    );

    const tmp = mkdtempSync(join(tmpdir(), "vigil-cli-test-"));
    const origCwd = process.cwd();
    try {
      writeFileSync(
        join(tmp, "settings.json"),
        JSON.stringify({
          seedUtxo: { txHash: "11".repeat(32), outputIndex: 0 },
          authKeyHash: "99".repeat(28),
          applyDelay: 0,
        }),
      );
      process.chdir(tmp);
      const brewed = MeshWallet.brew();
      const mnemonic = Array.isArray(brewed) ? brewed.join(" ") : String(brewed);
      setEnv({
        CARDANO_NETWORK: "preprod",
        BLOCKFROST_URL: secretUrl,
        MNEMONIC: mnemonic,
        VIGIL_TREASURY: TEST_TREASURY,
      });
      await expect(runCli(["operator", "--dry-run"])).rejects.toThrow(
        /^Could not reach blockfrost-url provider\.$/,
      );

      // With --every the service reports a failed pass and tries again.
      const stop = new AbortController();
      const failures: string[] = [];
      vi.spyOn(console, "error").mockImplementation((message) => {
        failures.push(String(message));
        if (failures.length === 2) stop.abort();
      });
      await runCli(["operator", "--dry-run", "--every", "0.01"], { signal: stop.signal });
      expect(failures).toEqual([
        "Operator pass failed: Could not reach blockfrost-url provider.",
        "Operator pass failed: Could not reach blockfrost-url provider.",
      ]);
    } finally {
      process.chdir(origCwd);
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("stops `operator` without a treasury, requires `--delay` on `settings-init`, and refuses short delays on mainnet", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "vigil-cli-sec-"));
    const origCwd = process.cwd();
    try {
      process.chdir(tmp);
      const brewed = MeshWallet.brew();
      const mnemonic = Array.isArray(brewed) ? brewed.join(" ") : String(brewed);

      // `operator` without --treasury or VIGIL_TREASURY stops cleanly.
      setEnv({
        CARDANO_NETWORK: "preprod",
        BLOCKFROST_URL: "http://127.0.0.1:1",
        MNEMONIC: mnemonic,
      });
      await expect(runCli(["operator", "--dry-run"])).rejects.toThrow(
        /Missing treasury address.*--treasury.*VIGIL_TREASURY/,
      );

      // `settings-init` without --delay fails before touching the network.
      await expect(runCli(["settings-init"])).rejects.toThrow(
        /Missing required flag --delay <ms>/,
      );

      // `settings-init` on mainnet refuses any delay below one epoch (432,000,000 ms).
      setEnv({
        CARDANO_NETWORK: "mainnet",
        BLOCKFROST_URL: "http://127.0.0.1:1",
        MNEMONIC: mnemonic,
      });
      await expect(runCli(["settings-init", "--delay", "0"])).rejects.toThrow(
        /--delay on mainnet must be at least one epoch \(432000000 ms\)/,
      );
      await expect(runCli(["settings-init", "--delay", "431999999"])).rejects.toThrow(
        /--delay on mainnet must be at least one epoch \(432000000 ms\)/,
      );
    } finally {
      process.chdir(origCwd);
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("explains epoch-boundary reward rejections and timeouts for `withdraw` and `close`", () => {
    const withdrawSubmit = formatRewardTxError(
      "withdraw",
      "submit",
      new Error('Transaction rejected: ConwayIncompleteWithdrawals {supplied: 1, expected: 2}'),
    );
    expect(withdrawSubmit.message).toContain("reward balance changed");
    expect(withdrawSubmit.message).toContain("running `withdraw` again is safe");
    expect(withdrawSubmit.message).toContain("ledger rule ConwayIncompleteWithdrawals");
    expect(
      formatRewardTxError("withdraw", "submit", new Error("WithdrawalsNotInRewards (fromList [])"))
        .message,
    ).toContain("ledger rule WithdrawalsNotInRewards");

    const closeSubmit = formatRewardTxError(
      "close",
      "submit",
      new Error("Transaction rejected: StakeKeyHasNonZeroAccountBalanceDELEG (Coin 84867387)"),
    );
    expect(closeSubmit.message).toContain("new staking rewards arrived");
    expect(closeSubmit.message).toContain("running `close` again is safe");

    const withdrawTimeout = formatRewardTxError(
      "withdraw",
      "confirm",
      new Error("tx abc123: timed out after 180000ms (lastError=404)"),
      "abc123",
    );
    expect(withdrawTimeout.message).toContain("abc123");
    expect(withdrawTimeout.message).toContain("epoch boundary");
    expect(withdrawTimeout.message).toContain("running `withdraw` again is safe");

    const closeTimeout = formatRewardTxError(
      "close",
      "confirm",
      new Error("tx def456: timed out after 180000ms (lastError=404)"),
      "def456",
    );
    expect(closeTimeout.message).toContain("def456");
    expect(closeTimeout.message).toContain("running `close` again is safe");

    // Unrelated errors pass through unchanged.
    const unrelated = new Error("Insufficient funds");
    expect(formatRewardTxError("withdraw", "submit", unrelated)).toBe(unrelated);
    // A confirmation failure that is not a timeout is not explained away either.
    const refused = new Error("connect ECONNREFUSED");
    expect(formatRewardTxError("close", "confirm", refused, "def456")).toBe(refused);
  });
});

describe("describeCliError", () => {
  it("gives MeshJS's empty provider error a message and leaves other errors alone", () => {
    expect(describeCliError("{}")).toMatch(/empty error/);
    expect(describeCliError(new Error("{}"))).toMatch(/empty error/);
    expect(describeCliError(new Error("Missing --delay"))).toBe("Missing --delay");
  });
});

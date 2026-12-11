import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { BlockfrostProvider, KoiosProvider, YaciProvider } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  demeterUrl as indexDemeterUrl,
  isValidDemeterApiKey as indexIsValidDemeterApiKey,
} from "./index.js";
import {
  type ChainProvider,
  createProvider,
  demeterUrl as nodeDemeterUrl,
  formatProviderError,
  isValidDemeterApiKey as nodeIsValidDemeterApiKey,
  loadProviderEnv,
  PROVIDER_HTTP_TIMEOUT_MS,
  waitUntil,
} from "./node.js";

/** A provider whose latest block carries the given chain time (POSIX ms). */
function providerAt(chainTime: () => number): ChainProvider {
  return {
    get: async () => ({ time: Math.floor(chainTime() / 1000) }),
  } as unknown as ChainProvider;
}

async function outcome(wait: Promise<void>, advanceMs: number): Promise<string> {
  const settled = wait.then(
    () => "reached",
    (err: Error) => err.message,
  );
  await vi.advanceTimersByTimeAsync(advanceMs);
  return settled;
}

describe("waitUntil", () => {
  it("counts its timeout from the target time, so a long wait is not a failure", async () => {
    vi.useFakeTimers();
    try {
      const target = Date.now() + 60_000;
      const wait = waitUntil(providerAt(Date.now), target, 5_000);
      expect(await outcome(wait, 64_000)).toBe("reached");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails when the chain is still behind the target after the timeout", async () => {
    vi.useFakeTimers();
    try {
      const wait = waitUntil(providerAt(() => 0), Date.now() + 10_000, 5_000);
      expect(await outcome(wait, 20_000)).toMatch(/timed out after 5000ms/);
    } finally {
      vi.useRealTimers();
    }
  });
});

const PROVIDER_ENV_KEYS = [
  "CARDANO_NETWORK",
  "INDEXER_URL",
  "YACI_ADMIN_URL",
  "BLOCKFROST_PROJECT_ID",
  "BLOCKFROST_URL",
  "KOIOS_URL",
  "KOIOS_TOKEN",
  "DEMETER_API_KEY",
] as const;

describe("loadProviderEnv precedence & createProvider", () => {
  const savedEnv = new Map<string, string | undefined>();
  for (const key of PROVIDER_ENV_KEYS) savedEnv.set(key, process.env[key]);

  function setEnv(vars: Partial<Record<(typeof PROVIDER_ENV_KEYS)[number], string>>) {
    for (const key of PROVIDER_ENV_KEYS) delete process.env[key];
    for (const [key, val] of Object.entries(vars)) {
      if (val !== undefined) process.env[key] = val;
    }
  }

  afterEach(() => {
    for (const key of PROVIDER_ENV_KEYS) {
      const orig = savedEnv.get(key);
      if (orig === undefined) delete process.env[key];
      else process.env[key] = orig;
    }
  });

  it("follows strict precedence: INDEXER_URL > BLOCKFROST_PROJECT_ID > BLOCKFROST_URL > KOIOS > DEMETER", () => {
    setEnv({
      CARDANO_NETWORK: "preprod",
      INDEXER_URL: "http://localhost:8080/api/v1",
      BLOCKFROST_PROJECT_ID: "preprod123",
      BLOCKFROST_URL: "https://bf.example",
      KOIOS_URL: "https://koios.example/api/v1",
      DEMETER_API_KEY: "dmtr123",
    });
    const r1 = loadProviderEnv([]);
    expect(r1.ok && r1.env.provider).toEqual({ kind: "yaci", url: "http://localhost:8080/api/v1", adminUrl: undefined });

    setEnv({
      CARDANO_NETWORK: "preprod",
      BLOCKFROST_PROJECT_ID: "preprod123",
      BLOCKFROST_URL: "https://bf.example",
      KOIOS_URL: "https://koios.example/api/v1",
      DEMETER_API_KEY: "dmtr123",
    });
    const r2 = loadProviderEnv([]);
    expect(r2.ok && r2.env.provider).toEqual({
      kind: "blockfrost",
      source: "blockfrost",
      url: "https://cardano-preprod.blockfrost.io/api/v0",
      projectId: "preprod123",
    });

    setEnv({
      CARDANO_NETWORK: "preprod",
      BLOCKFROST_URL: "https://bf.example",
      KOIOS_URL: "https://koios.example/api/v1",
      DEMETER_API_KEY: "dmtr123",
    });
    const r3 = loadProviderEnv([]);
    expect(r3.ok && r3.env.provider).toEqual({
      kind: "blockfrost",
      source: "blockfrost-url",
      url: "https://bf.example",
    });

    // KOIOS_TOKEN alone defaults URL from CARDANO_NETWORK.
    setEnv({
      CARDANO_NETWORK: "preprod",
      KOIOS_TOKEN: "tok123",
      DEMETER_API_KEY: "dmtr123",
    });
    const r4 = loadProviderEnv([]);
    expect(r4.ok && r4.env.provider).toEqual({
      kind: "koios",
      url: "https://preprod.koios.rest/api/v1",
      token: "tok123",
    });

    setEnv({
      CARDANO_NETWORK: "preview",
      DEMETER_API_KEY: "dmtr123",
    });
    const r5 = loadProviderEnv([]);
    expect(r5.ok && r5.env.provider).toEqual({
      kind: "blockfrost",
      source: "demeter",
      url: "https://dmtr123.cardano-preview.blockfrost-m1.demeter.run/api/v0",
    });

    // Missing all providers reports the missing variable list.
    setEnv({ CARDANO_NETWORK: "preprod" });
    const rNone = loadProviderEnv([]);
    expect(rNone.ok).toBe(false);
    if (!rNone.ok) {
      expect(rNone.missing.join(" ")).toContain("BLOCKFROST_PROJECT_ID");
      expect(rNone.missing.join(" ")).toContain("KOIOS_URL");
    }

    // Mismatched BLOCKFROST_PROJECT_ID network prefix fails.
    setEnv({ CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "mainnet123" });
    const rMismatch = loadProviderEnv([]);
    expect(rMismatch.ok).toBe(false);
  });

  it("constructs matching providers and omits Authorization header on custom Koios URL without token", async () => {
    expect(createProvider({ kind: "yaci", url: "http://127.0.0.1:8080/api/v1" })).toBeInstanceOf(
      YaciProvider,
    );
    expect(
      createProvider({
        kind: "blockfrost",
        source: "blockfrost-url",
        url: "http://127.0.0.1:3000",
      }),
    ).toBeInstanceOf(BlockfrostProvider);
    expect(
      createProvider({ kind: "koios", url: "https://preprod.koios.rest/api/v1" }),
    ).toBeInstanceOf(KoiosProvider);

    const seenAuth: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seenAuth.push(req.headers.authorization);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          { epoch_no: 1, abs_slot: 1, block_time: 1700000000, hash: "aa", block_no: 1 },
        ]),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const customUrl = `http://127.0.0.1:${port}/api/v1`;

    try {
      const noToken = createProvider({ kind: "koios", url: customUrl });
      expect(noToken).toBeInstanceOf(KoiosProvider);
      await noToken.get("/tip");

      const withToken = createProvider({ kind: "koios", url: customUrl, token: "my-token" });
      await withToken.get("/tip");

      expect(seenAuth).toEqual([undefined, "Bearer my-token"]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("formats unreachable provider errors with provider kind only and no URL", () => {
    const cfg = {
      kind: "blockfrost" as const,
      source: "blockfrost-url" as const,
      url: "https://secret-key-host.example/api/v0",
    };
    const xhrErr = formatProviderError(new ReferenceError("XMLHttpRequest is not defined"), cfg);
    expect(xhrErr.message).toBe("Could not reach blockfrost-url provider.");
    expect(xhrErr.message).not.toContain("secret-key-host");

    const fetchErr = formatProviderError(new TypeError("fetch failed"), {
      kind: "koios",
      url: "https://private-koios.example/api/v1",
    });
    expect(fetchErr.message).toBe("Could not reach koios provider.");
    expect(fetchErr.message).not.toContain("private-koios");

    const emptyStrErr = formatProviderError("{}", {
      kind: "koios",
      url: "https://private-koios.example/api/v1",
    });
    expect(emptyStrErr.message).toBe(
      "The koios provider returned an empty error. Try again in a few seconds.",
    );
    expect(emptyStrErr.message).not.toContain("private-koios");

    const emptyObjErr = formatProviderError(new Error("{}"), cfg);
    expect(emptyObjErr.message).toBe(
      "The blockfrost-url provider returned an empty error. Try again in a few seconds.",
    );
    expect(emptyObjErr.message).not.toContain("secret-key-host");
  });

  it("installs finite Axios timeouts on Yaci, Blockfrost, and Koios providers", () => {
    const readTimeouts = (p: ChainProvider) => {
      const x = p as unknown as {
        _axiosInstance?: { defaults?: { timeout?: number } };
        _adminAxiosInstance?: { defaults?: { timeout?: number } };
      };
      return {
        main: x._axiosInstance?.defaults?.timeout,
        admin: x._adminAxiosInstance?.defaults?.timeout,
      };
    };

    const yaci = createProvider({
      kind: "yaci",
      url: "http://127.0.0.1:8080/api/v1",
      adminUrl: "http://127.0.0.1:10000",
    });
    expect(yaci).toBeInstanceOf(YaciProvider);
    expect(readTimeouts(yaci).main).toBe(PROVIDER_HTTP_TIMEOUT_MS);
    expect(readTimeouts(yaci).admin).toBeGreaterThan(0);

    const bf = createProvider({
      kind: "blockfrost",
      source: "blockfrost-url",
      url: "https://bf.example/api/v0",
    });
    expect(bf).toBeInstanceOf(BlockfrostProvider);
    expect(readTimeouts(bf).main).toBe(PROVIDER_HTTP_TIMEOUT_MS);

    const koiosPublic = createProvider({
      kind: "koios",
      url: "https://preprod.koios.rest/api/v1",
    });
    expect(koiosPublic).toBeInstanceOf(KoiosProvider);
    expect(readTimeouts(koiosPublic).main).toBe(PROVIDER_HTTP_TIMEOUT_MS);

    const koiosCustom = createProvider({
      kind: "koios",
      url: "https://koios.example/api/v1",
    });
    expect(koiosCustom).toBeInstanceOf(KoiosProvider);
    expect(readTimeouts(koiosCustom).main).toBe(PROVIDER_HTTP_TIMEOUT_MS);
  });
});

describe("demeterUrl & isValidDemeterApiKey", () => {
  it("re-exports the exact same browser-safe functions from package root and ./node", () => {
    expect(nodeDemeterUrl).toBe(indexDemeterUrl);
    expect(nodeIsValidDemeterApiKey).toBe(indexIsValidDemeterApiKey);
  });

  it("builds Demeter URLs per network and trims whitespace", () => {
    expect(indexDemeterUrl("preprod", "  dmtr_blockfrost1_abc-123  ")).toBe(
      "https://dmtr_blockfrost1_abc-123.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
    );
    expect(indexDemeterUrl("mainnet", "dmtr_key")).toBe(
      "https://dmtr_key.cardano-mainnet.blockfrost-m1.demeter.run/api/v0",
    );
    expect(indexDemeterUrl("preview", "a".repeat(63))).toBe(
      `https://${"a".repeat(63)}.cardano-preview.blockfrost-m1.demeter.run/api/v0`,
    );
  });

  it("rejects keys that cannot form a valid DNS hostname label without echoing the key", () => {
    const invalid = [
      "",
      "   ",
      "-leading-hyphen",
      "trailing-hyphen-",
      "has.dot",
      "has space",
      "has/slash",
      "https://dmtr_key.cardano-preprod.blockfrost-m1.demeter.run",
      "dmtr_key@host",
      "a".repeat(64),
    ];
    for (const bad of invalid) {
      expect(indexIsValidDemeterApiKey(bad)).toBe(false);
      expect(() => indexDemeterUrl("preprod", bad)).toThrow(/Invalid Demeter API key/);
      try {
        indexDemeterUrl("preprod", bad);
      } catch (err) {
        if (bad.trim().length > 2) {
          expect((err as Error).message).not.toContain(bad.trim());
        }
      }
    }
  });
});

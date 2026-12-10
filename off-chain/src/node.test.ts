import { describe, expect, it, vi } from "vitest";
import { type ChainProvider, waitUntil } from "./node.js";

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

export function isBlockHeight(height) {
  return Number.isSafeInteger(height) && height >= 0;
}

// The caller supplies both observations from the same poll, never a cached tip.
export function storeHasCaughtUp(store, node, target) {
  return isBlockHeight(store) && isBlockHeight(node) && store >= target && Math.abs(node - store) <= 1;
}

// Reuse the one-chain samples. null means connection refused; an unknown or
// invalid reading breaks the observation window rather than proving a stall.
export function createStartupGuard() {
  let first;
  let previous;
  let attempted = false;
  return {
    get attempted() { return attempted; },
    shouldRestart(node, store, agree, now = performance.now()) {
      if (attempted) return false;
      if (!agree || !isBlockHeight(node) || !(store === null || isBlockHeight(store))) {
        first = undefined;
        return false;
      }
      const advancing = node > previous;
      if (!first || store !== first.store || node < previous) first = { node, store, now };
      previous = node;
      if (advancing && now - first.now >= 60_000 && node - first.node >= 10 &&
          (store === null || node - store >= 10)) {
        attempted = true; // Consume the single attempt even if the restart fails.
        return true;
      }
      return false;
    },
  };
}

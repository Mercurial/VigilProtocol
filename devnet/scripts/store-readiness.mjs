export function isBlockHeight(height) {
  return Number.isSafeInteger(height) && height >= 0;
}

// The caller supplies both observations from the same poll, never a cached tip.
export function storeHasCaughtUp(store, node, target) {
  return isBlockHeight(store) && isBlockHeight(node) && store >= target && Math.abs(node - store) <= 1;
}

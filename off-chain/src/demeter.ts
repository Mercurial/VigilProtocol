// Browser-safe Demeter Blockfrost-compatible URL builder and API key validation.
// Re-exported from the package root (for frontends) and from `./node.js`.

export type DemeterNetwork = "mainnet" | "preprod" | "preview";

/** Maximum length of a single DNS hostname label (RFC 1035). */
const MAX_DNS_LABEL_LENGTH = 63;

/** Hostname-safe characters allowed in a Demeter API key label. */
const DEMETER_KEY_CHARS = /^[A-Za-z0-9_-]+$/;

/**
 * True when `apiKey` (after trimming) can form a valid DNS hostname label for
 * `https://<key>.cardano-<network>.blockfrost-m1.demeter.run/api/v0`.
 */
export function isValidDemeterApiKey(apiKey: string): boolean {
  const key = apiKey.trim();
  return (
    key.length > 0 &&
    key.length <= MAX_DNS_LABEL_LENGTH &&
    DEMETER_KEY_CHARS.test(key) &&
    !key.startsWith("-") &&
    !key.endsWith("-")
  );
}

/**
 * Demeter's Blockfrost-compatible API base URL, authenticated by the key in
 * the hostname. Trims `apiKey` and rejects keys that cannot form a valid
 * hostname label (never echoing the rejected value).
 */
export function demeterUrl(network: DemeterNetwork, apiKey: string): string {
  const key = apiKey.trim();
  if (!isValidDemeterApiKey(key)) {
    throw new Error(
      "Invalid Demeter API key: use 1 to 63 letters, digits, underscores, or hyphens (not starting or ending with a hyphen).",
    );
  }
  return `https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
}

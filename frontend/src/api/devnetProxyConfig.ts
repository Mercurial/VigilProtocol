// Zero-dependency URL and Vite devnet-proxy helpers shared between `vite.config.ts`,
// `devnetEnv.ts`, and unit tests. Safe in both Node (`tsconfig.node.json`) and browser
// (`tsconfig.app.json`) without importing Node built-ins, JSON, or MeshJS.

export function isLoopbackUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

const DEMETER_HOST_RE = /^[^.]+(\.cardano-[a-z0-9-]+\.[a-z0-9-]+\.demeter\.run(?::\d+)?)$/i

/** Format a one-line warning for a non-loopback `INDEXER_URL` without ever echoing secrets or query params. */
export function formatIgnoredIndexerWarning(rawIndexerUrl: string): string {
  let target = '(invalid URL)'
  try {
    const u = new URL(rawIndexerUrl)
    if (u.host) {
      const m = DEMETER_HOST_RE.exec(u.host)
      target = m ? `[redacted]${m[1]}` : /^dmtr_/i.test(u.hostname) ? '[redacted]' : u.host
    }
  } catch {
    // leave '(invalid URL)' so an unparseable value that might hold a token is never echoed
  }
  return (
    `[vigil] Ignoring non-loopback INDEXER_URL (${target}): ` +
    'only a local devnet on this machine is joined automatically; ' +
    'set a provider in frontend/.env.local or the Provider dialog for anything else.'
  )
}

export interface DevnetViteResolution {
  rootIndexerUrl: string
  devnetServiceUrl: string
  hasDevnetProxy: boolean
  ignoredWarning: string | null
}

/** Resolve Vite's build-time devnet defines: enabled only on `vite serve` with a loopback `INDEXER_URL`. */
export function resolveViteDevnetConfig(options: {
  command: 'serve' | 'build'
  isVitest: boolean
  rawIndexerUrl: string
}): DevnetViteResolution {
  const isDevServe = options.command === 'serve' && !options.isVitest
  const raw = isDevServe ? options.rawIndexerUrl.trim() : ''
  const rootIndexerUrl = raw && isLoopbackUrl(raw) ? raw : ''
  const hasDevnetProxy = Boolean(rootIndexerUrl)
  const ignoredWarning = isDevServe && raw && !rootIndexerUrl ? formatIgnoredIndexerWarning(raw) : null
  return {
    rootIndexerUrl,
    devnetServiceUrl: hasDevnetProxy ? '/devnet-api' : '',
    hasDevnetProxy,
    ignoredWarning,
  }
}

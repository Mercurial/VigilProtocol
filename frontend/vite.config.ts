import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import type { ProxyOptions } from 'vite'
import { defineConfig } from 'vitest/config'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { yaciAccountBypass } from './yaciAccountBypass.ts'
import { isLoopbackUrl, resolveViteDevnetConfig } from './src/api/devnetProxyConfig.ts'

// Read cardano-init's shared root ../.env seam so `just frontend` / `just dev`
// automatically join a running local devnet during `vite serve` while staying on
// preprod whenever root ../.env is blank. Never baked into production `vite build`.
function readRootEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  const rootEnvPath = resolve(import.meta.dirname, '..', '.env')
  if (!existsSync(rootEnvPath)) return out
  try {
    const raw = readFileSync(rootEnvPath, 'utf-8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
      if (key) out[key] = val
    }
  } catch {
    // ignore unreadable root .env
  }
  return out
}

let warnedIgnoredIndexer = false

function splitOriginAndPath(urlStr: string): { origin: string; basePath: string } {
  const u = new URL(urlStr)
  return { origin: u.origin, basePath: u.pathname.replace(/\/+$/, '') }
}

// Public Koios hosts omit Access-Control-Allow-Origin on data responses, so
// local dev and preview servers proxy /koios/<network> to the matching host.
const koiosProxy: Record<string, { target: string; changeOrigin: boolean; rewrite?: (path: string) => string }> = {
  '/koios/mainnet': {
    target: 'https://api.koios.rest',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/koios\/mainnet/, '/api/v1'),
  },
  '/koios/preprod': {
    target: 'https://preprod.koios.rest',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/koios\/preprod/, '/api/v1'),
  },
  '/koios/preview': {
    target: 'https://preview.koios.rest',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/koios\/preview/, '/api/v1'),
  },
}

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  const isVitest = Boolean(process.env.VITEST)
  const rootEnv = command === 'serve' && !isVitest ? readRootEnv() : {}
  const rawIndexerUrl = (process.env.INDEXER_URL ?? rootEnv.INDEXER_URL ?? '').trim()
  const devnet = resolveViteDevnetConfig({ command, isVitest, rawIndexerUrl })
  if (devnet.ignoredWarning && !warnedIgnoredIndexer) {
    warnedIgnoredIndexer = true
    console.warn(devnet.ignoredWarning)
  }

  const rootIndexerUrl = devnet.rootIndexerUrl
  const devnetServiceUrl = (process.env.VIGIL_DEVNET_SERVICE_URL ?? 'http://127.0.0.1:8787').trim()

  const serverProxy: Record<string, ProxyOptions> = { ...koiosProxy }
  if (rootIndexerUrl) {
    const idx = splitOriginAndPath(rootIndexerUrl)
    const apiPath = idx.basePath || '/api/v1'
    serverProxy['/yaci-api'] = {
      target: idx.origin,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/yaci-api/, apiPath),
      bypass: yaciAccountBypass(rootIndexerUrl, apiPath),
    }
    if (isLoopbackUrl(devnetServiceUrl)) {
      const svc = splitOriginAndPath(devnetServiceUrl)
      serverProxy['/devnet-api'] = {
        target: svc.origin,
        changeOrigin: true,
        rewrite: (path: string) => path.replace(/^\/devnet-api/, svc.basePath),
      }
    }
  }

  return {
    define: {
      __VIGIL_ROOT_INDEXER_URL__: JSON.stringify(rootIndexerUrl),
      __VIGIL_DEVNET_SERVICE_URL__: JSON.stringify(devnet.devnetServiceUrl),
      __VIGIL_DEVNET_PROXY__: JSON.stringify(devnet.hasDevnetProxy),
    },
    plugins: [
      react(),
      // MeshJS 2.0.1 (@meshsdk/core-cst + cbor) references Node built-ins in browser bundles.
      // Skip polyfills under Vitest so Node tests keep real process.env and built-ins.
      ...(process.env.VITEST
        ? []
        : [
            nodePolyfills({
              include: ['buffer', 'crypto', 'events', 'process', 'stream', 'util'],
              globals: { Buffer: true, global: true, process: true },
            }),
          ]),
    ],
    resolve: {
      // Share one instance of MeshJS and ContractsLibrary across frontend and the linked ../off-chain package.
      dedupe: ['@meshsdk/core', '@meshsdk/provider', '@contracts-library/meshjs'],
    },
    server: { proxy: serverProxy },
    preview: { proxy: koiosProxy },
    test: {
      // The unit tests build and sign real transactions with MeshJS, which is
      // CPU-bound: the longest takes about 4 s here and went past Vitest's 5 s
      // default on a slower CI runner.
      testTimeout: 30_000,
      exclude: ['e2e/*.spec.ts', 'node_modules/**'],
    },
  }
})

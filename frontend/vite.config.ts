import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

// Public Koios hosts omit Access-Control-Allow-Origin on data responses, so
// local dev and preview servers proxy /koios/<network> to the matching host
// (forwarding Authorization when the user supplied a bearer token).
const koiosProxy = {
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
export default defineConfig({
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
  server: { proxy: koiosProxy },
  preview: { proxy: koiosProxy },
  test: {
    // The unit tests build and sign real transactions with MeshJS, which is
    // CPU-bound: the longest takes about 4 s here and went past Vitest's 5 s
    // default on a slower CI runner.
    testTimeout: 30_000,
  },
})

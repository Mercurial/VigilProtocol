import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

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
})

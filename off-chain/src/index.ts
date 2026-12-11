// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { Account, ProtocolSettings, decideRebalance } from "vigil-off-chain";
//
// Node-only helpers (env loading, wallet setup, deployment persistence) live
// behind the "vigil-off-chain/node" subpath so they never reach a
// browser bundle.
export * from "./account.js";
export * from "./demeter.js";
export * from "./discovery.js";
export * from "./metadata.js";
export * from "./optimizer.js";
export * from "./pools.js";
export * from "./settings.js";
export * from "./simulator.js";

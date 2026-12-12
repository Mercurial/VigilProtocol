# Devnet (Yaci DevKit)

[Yaci DevKit](https://devkit.yaci.xyz) runs a private Cardano chain on your
machine: a local node plus the Yaci Store indexer, which serves a
Blockfrost-compatible API at `http://localhost:8080/api/v1/`, and a faucet for
test wallets. Nothing here is deployed and no real funds are involved.

This directory is the bare devnet. The full local Vigil stack (four block
producers, the devnet service and the web app) is `just dev` at the repository
root; see [docs/development.md](../docs/development.md#run-the-local-stack).

## Commands

| Command | What it does |
|---|---|
| `just test` | Starts a throwaway devnet, runs `integration.test.mjs` against it and always tears it down. Skips and passes if `yaci-devkit` isn't installed. |
| `just dev` | Starts a devnet that stays up and writes its connection details to `../.env`. Ctrl-C to stop. |
| `just devnet-recover-store` (repository root) | Restarts a stalled or unreachable indexer on the full local stack without resetting the chain. |
| `just clean` | Stops the devnet and clears the connection details from `../.env`. |
| `just build` | Does nothing; a devnet has nothing to build. |

`just test` waits until the chain is advancing and the faucet can fund an
address before running the test.

## Connecting

`just dev` writes these keys to `../.env`:

```
INDEXER_URL=http://localhost:8080/api/v1/
INDEXER_PORT=8080
YACI_ADMIN_URL=http://localhost:10000
```

When `INDEXER_URL` is set, the off-chain code talks to the devnet through
MeshJS's `YaciProvider`. When it isn't, it uses the public provider you
configure (see `off-chain/.env.example`).

## Installing Yaci DevKit

```bash
npm install -g @bloxbean/yaci-devkit
```

To use the Docker distribution instead, replace the last line of the `dev`
recipe with the devkit directory's `./bin/devkit.sh start`. The
[DevKit docs](https://devkit.yaci.xyz/introduction) cover both.

## Funding test wallets

In the running devnet shell:

```
devnet:default> topup addr_test1... 1000
```

From code, use the admin API at `YACI_ADMIN_URL`; with MeshJS,
`await provider.addressTopup(address, lovelace)`.

## The integration test

`integration.test.mjs` needs no dependencies (it uses Node's built-in `fetch`).
It checks that the devnet serves its latest block and that the on-chain
blueprint loads, if it has been built.

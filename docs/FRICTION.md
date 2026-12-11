# Friction log

Problems met while getting `just build` and `CARDANO_INIT_REQUIRE_DEVNET=1 just test`
green on a freshly generated project (`cardano-init 0.6.1 --contracts-library --devnet yaci`).
Build machine: Apple silicon Mac; all work ran in an Ubuntu 26.04 arm64 container
(Apple `container`), with Docker inside it.

## Pinned versions

| Tool / library | Version |
| --- | --- |
| cardano-init | 0.6.1 |
| Node.js | 24.16.0 |
| npm | 11.13.0 |
| just | 1.59.0 |
| Aiken compiler | v1.1.24 |
| aiken-lang/stdlib | v4.0.0 |
| input-output-hk/contracts-library-aiken | v0.2.0 |
| @contracts-library/meshjs | 0.2.0 |
| @meshsdk/core | 2.0.1 |
| dotenv | 16.6.1 |
| typescript | 5.9.3 |
| vitest | 2.1.9 |
| tsx | 4.23.15 |
| @types/node | 22.20.8 |
| Yaci DevKit (yaci-cli) | 0.12.0 (Docker image `bloxbean/yaci-cli@sha256:da19478266ec2ff2c82bf5211ca8a2f5f18692f871d50ebce1c86d9d48e2e38d`) |
| cardano-node (inside the Yaci image) | 11.0.1 |
| Docker | 29.1.3 |
| git | 2.53.0 |
| gh | 2.106.0 |

Lockfiles `off-chain/package-lock.json` and `on-chain/aiken.lock` are committed, and
`off-chain/package.json` uses exact versions instead of ranges.

## Entries

### 1. The root `.env` is committed by cardano-init

- **What happened:** the generator commits a root `.env`.
- **Cause:** by design it is the shared "connection seam" between components. It holds only
  `CARDANO_NETWORK` and empty endpoint URLs; secrets go in the ignored `off-chain/.env`.
- **Fix:** none needed. Left exactly as generated.

### 2. First push rejected with GH007 (private email)

- **What happened:** `git push` was rejected with GH007 because the commit used a private
  email address.
- **Cause:** the GitHub account blocks pushes that expose its private email.
- **Fix:** re-authored the commit with the account's `users.noreply.github.com` address.
  The tree hash was identical before and after (`3f7699b35711f3a70d7c182cdfdac34d0faf7660`),
  so the content did not change.

### 3. The Yaci DevKit npm CLI has no Linux arm64 build

- **What happened:** `npm install -g @bloxbean/yaci-devkit` gives no usable `yaci-devkit`
  on Linux arm64. Version 0.12.0 only depends on `@bloxbean/yaci-devkit-linux-x64` and
  `@bloxbean/yaci-devkit-macos-arm64`.
- **Cause:** no Linux arm64 package is published.
- **Workaround:** a local shim, `/usr/local/bin/yaci-devkit`, kept outside the repo. It runs
  the same yaci-cli 0.12.0 from its arm64 Docker image, pinned by digest, and removes the
  container when it exits or is signalled (the devnet test script stops it with a signal to
  its process group). It also mounts a one-line `node.properties` (see entry 5). Full text:

```bash
#!/usr/bin/env bash
# Local arm64 shim for the Yaci DevKit npm CLI (@bloxbean/yaci-devkit), which
# has no Linux arm64 build. Runs the same yaci-cli 0.12.0 from its arm64
# Docker image, pinned by digest. Not part of the project repo.
set -u
IMAGE='bloxbean/yaci-cli@sha256:da19478266ec2ff2c82bf5211ca8a2f5f18692f871d50ebce1c86d9d48e2e38d'
NAME='yaci-devnet'

cleanup() {
  trap - EXIT INT TERM HUP
  [ -n "${LOGS_PID:-}" ] && kill "$LOGS_PID" 2>/dev/null
  docker stop -t 5 "$NAME" >/dev/null 2>&1
  docker rm -f "$NAME" >/dev/null 2>&1
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 129' HUP

# Remove a stale container from an earlier run.
docker rm -f "$NAME" >/dev/null 2>&1

# The image's default entrypoint (sh /app/yaci-cli.sh) fails under sh, so run
# the native binary directly.
# Mount the node mode the npm CLI ships with (Yano companion bootstrap).
PROPS=/usr/local/share/yaci-devkit/node.properties
docker run -d --init --network host --name "$NAME" \
  -v "$PROPS:/app/config/node.properties:ro" \
  --entrypoint /app/yaci-cli "$IMAGE" "$@" >/dev/null || exit 1

# Stream the container's output, and wait with the `wait` builtin so a trapped
# signal interrupts it at once.
docker logs -f "$NAME" 2>&1 &
LOGS_PID=$!
wait "$LOGS_PID"
status=$(docker inspect -f '{{.State.ExitCode}}' "$NAME" 2>/dev/null || echo 1)
exit "$status"
```

`/usr/local/share/yaci-devkit/node.properties`:

```properties
# Same node mode as the npm CLI's bundled config/node.properties (0.12.0).
# Without this file the Docker image runs the Haskell node alone, whose
# protocol parameters lack the PlutusV2 cost model, and the faucet fails.
nodeMode=companion
```

Note: `just stop` in `devnet/` targets the npm CLI's PID file and `~/.yaci-cli/`, so it does
not stop the shim's container. Use `docker rm -f yaci-devnet` if one is left behind.
The shim shows up in `ps` as `bash`, not `yaci-devkit`.

- **Later:** the stock npm CLI on x86-64 Linux is what the repository's CI uses
  (`.github/workflows/ci.yml`), so the tests run with both: the shim here, the stock CLI
  there.

### 4. The Yaci Docker image's default entrypoint fails under `sh`

- **What happened:** running the image with its default entrypoint (`sh /app/yaci-cli.sh`)
  fails before yaci-cli starts.
- **Cause:** the entrypoint script is not compatible with `sh`.
- **Workaround:** the shim uses `--entrypoint /app/yaci-cli` to run the native binary directly.

### 5. Devnet faucet fails with HTTP 500 "Topup failed" (arm64 Docker image only)

- **What happened:** with the image run as-is, the chain and the indexer came up, but every
  faucet call (`POST /local-cluster/api/addresses/topup`) returned HTTP 500 "Topup failed",
  so `devnet-test.sh` timed out after 150 s ("Devnet did not become ready"). yaci-cli also
  logged "Plutus cost models update failed: null" at startup.
- **Cause:** without a `node.properties`, the image runs the Haskell cardano-node 11.0.1 on
  its own. That node ignores the PlutusV2 cost model at the top level of the Alonzo genesis,
  so the live protocol parameters held only PlutusV1 and PlutusV3. yaci-cli's transaction
  builder (`LocalProtocolParamSupplier.cborToCostModel`) then threw a NullPointerException
  for the missing PlutusV2 entry on every transaction, the faucet included. The npm CLI ships
  a `config/node.properties` with `nodeMode=companion` (Yano bootstraps the chain, then the
  Haskell node takes over); the Docker image has no such file.
- **Workaround:** the shim mounts a `node.properties` with `nodeMode=companion`, the npm CLI's
  setting. The protocol parameters then hold PlutusV1, PlutusV2 and PlutusV3, the cost-model
  proposal succeeds and the faucet answers "Topup successful". Nothing in the repo changed.

### 6. x86-64 container under Apple's x86 translation: tried and abandoned

- **What happened:** to use the stock npm CLI, an x86-64 Linux container under Apple's x86
  translation was tried. GNU tar 1.35 failed with "Function not implemented", and Aiken
  v1.1.24 (x86-64) died with "Illegal instruction" while compiling stdlib. The stock Yaci
  npm CLI itself did work there.
- **Cause:** gaps in the translation layer's support for some system calls and CPU
  instructions.
- **Workaround:** went back to the native arm64 container with the shim (entries 3–5).

### 7. The generator defaults to preview and has no preprod flag

- **What happened:** `cardano-init` writes `CARDANO_NETWORK=preview`; there is no option to
  generate for preprod.
- **Cause:** generator limitation.
- **Workaround:** none needed here; all tests run on the local devnet. Changing network
  means editing `.env` by hand.

### 8. On-chain library v0.1.0 versus off-chain package 0.2.0

- **What happened:** the generator pins `input-output-hk/contracts-library-aiken` v0.1.0
  on-chain and `@contracts-library/meshjs` 0.2.0 off-chain, although `on-chain/aiken.toml`
  says to bump them together.
- **Cause:** the two packages are versioned separately; the off-chain package ships the
  Settings validator precompiled.
- **Workaround:** kept both as generated. All tests pass with this pair, including the
  devnet integration test that launches Settings and redeems a gift card.
- **Update:** moved the pin to v0.2.0, the latest released ContractsLibrary version, on chain and off chain.

### 9. `.yaci-devnet.log` was not ignored

- **What happened:** `devnet/scripts/devnet-test.sh` writes `devnet/.yaci-devnet.log`, which
  contains devnet wallet keys, and the generated `.gitignore` did not cover it.
- **Fix:** added `.yaci-devnet.log` to `.gitignore`.

### 10. Generated blueprints showed as untracked

- **What happened:** after `just build`, `blueprint/plutus.json` and `on-chain/plutus.json`
  appeared as untracked files.
- **Cause:** they are build output. The project treats `blueprint/plutus.json` as a build
  artifact that consumers must cope without, and `just clean` deletes both files.
- **Fix:** added both paths to `.gitignore` instead of committing them; `just build`
  regenerates them, and `just test` rebuilds them first.

### 11. Harmless startup errors from the Yaci image

- **What happened:** yaci-cli prints "Node version is not set … download.properties",
  "Failed to download any yaci-store native variant" and "Yano version/tag is not set".
- **Cause:** the image has no `download.properties`; it already bundles the node, Yaci Store
  and Yano, so nothing needs downloading.
- **Fix:** none needed; the devnet starts normally.

### 12. The devnet test is slow

- **What happened:** a full `CARDANO_INIT_REQUIRE_DEVNET=1 just test` took about 7 minutes,
  of which the off-chain devnet integration test took about 6.
- **Cause:** the test waits for the Settings proposal's `applyAfter` time before applying it,
  on top of devnet startup.
- **Fix:** none; expected behaviour.

### 13. Yaci Store stalls on account queries, faucet races, and heavy-load epoch boundaries

- **What happened:** the off-chain lifecycle test occasionally hung until its 660 s timeout
  without reporting where, failed during wallet funding on back-to-back faucet top-ups, or
  stalled at an epoch boundary under heavy CPU load.
- **Cause:** Yaci Store serves `GET /accounts/{stake}` through a node local-state query that
  now and then hangs or returns HTTP 500 ("Current state [Idle] doesn't support this message")
  while the very next request succeeds in ~100 ms; MeshJS's `YaciProvider` sets no HTTP
  timeout, so one hung request stalled the whole test. The devnet faucet also fails if a
  second top-up is requested before the indexer sees the first, and under heavy CPU load the
  indexer itself can freeze at an epoch boundary.
- **Workaround:** kept entirely in `off-chain/src/account.integration.test.ts` (product code
  unchanged). The test wraps each lifecycle phase in a timed `step` with progress logging and
  polls with a 15 s per-attempt timeout that retries any error or timeout until the step's
  deadline, reporting the last value or error on failure. Wallet top-ups run one at a time,
  waiting until each top-up is indexed before requesting the next, and Settings proposals use
  a 30 s TTL. Indexer freezes under heavy CPU load remain a Yaci Store limitation.
- **Update:** the CLI's `waitForTx` and `waitUntil` in `off-chain/src/node.ts` now also give each
  attempt its own timeout and retry, so a stalled request no longer hangs a command.
- **Update:** caught step 8's 404 timeout live: `yaci-store-n2c` froze at epoch 5 slot 59 (`h188`)
  during step 7 and never recovered, while `cardano-node` went on and mined the withdrawal. The
  suspected trigger is the test polling `GET /accounts/{stake}` (a local-state query) across epoch
  boundaries: step 7 now waits on `blocks/latest` until the reward epoch first, and three runs in a
  row passed, which does not prove it. Separately, and on any network, a withdrawal or close built
  in one epoch and submitted in the next is rejected (`ConwayIncompleteWithdrawals`,
  `StakeKeyHasNonZeroAccountBalanceDELEG`); steps 8–9 rebuild and resubmit when that happens, and
  the CLI says so.

### 14. Public Koios omits `Access-Control-Allow-Origin` on data responses

- **What happened:** in a real browser, every Koios request from `frontend/` failed with status 0
  ("Failed to fetch") against `https://preprod.koios.rest/api/v1` and `https://api.koios.rest/api/v1`,
  while `curl` and Node succeeded (checked 10 Dec 2026).
- **Cause:** public Koios answers `OPTIONS` preflight requests with `access-control-allow-origin: *`,
  but omits `access-control-allow-origin` on the actual `GET`/`POST` data responses (returning only
  `vary: Origin`, `access-control-allow-headers`, and `access-control-allow-methods`), so browsers
  reject the response.
- **Fix:** added `/koios/{mainnet,preprod,preview}` proxy entries to `server.proxy` and
  `preview.proxy` in `frontend/vite.config.ts` (forwarding `Authorization` when a token is set),
  and made `frontend/src/api/provider.ts` route empty or public Koios URLs through
  `${location.origin}/koios/${network}` in a browser while leaving custom URLs and Node/Vitest runs
  unchanged. A static deployment needs Blockfrost, a CORS-enabled Koios endpoint, or its own proxy.

### 15. Public Koios preprod is several servers that do not agree

- **What happened:** while deploying to preprod through `https://preprod.koios.rest/api/v1`
  (10 Dec 2026), about one call in three failed: a transaction built right after another was
  rejected with `All inputs are spent. Transaction has probably already been included`, a funded
  wallet had "no UTxOs", the Settings UTxO was "not found" seconds after `status` had shown it,
  a submit failed with `TxSubmitFail … Network.Socket.connect … does not exist`, and one command
  printed only `{}`.
- **Cause:** the name is served by several instances. Repeated `GET /tip` calls returned tips
  about 20 blocks (six and a half minutes) apart, so a read can land on a server that has not seen
  the previous transaction; one instance had a broken submit backend. The `{}` is MeshJS 2.0.1:
  its providers `JSON.stringify` a non-HTTP error, which gives `{}`, and throw that string.
- **Workaround:** every step succeeded within one to three tries a few seconds apart, and no
  rejected transaction was ever half-applied. The CLI now gives the empty error a message, and a
  confirmed transaction is never shown as pending again. In the web app, read and build errors
  from stale or broken nodes still report provider trouble, while after signing the app submits
  through the wallet first (falling back to the provider with the same signed bytes) and treats
  transient or backend failures as an unknown outcome, tracking the hash on chain instead of
  claiming "nothing was sent". When a submit answers that inputs are already spent, the app looks
  up the signed transaction hash first, keeps tracking any hash previously recorded as uncertain,
  and otherwise reports that the transaction was not accepted and asks the user to check recent
  wallet activity. A Blockfrost project, a Koios token on a single instance, or a Demeter port
  avoids it (Demeter was run with a real key on 11 December 2026; the figures are in
  [ADR 0015](adr/0015-web-app-chain-providers.md)).

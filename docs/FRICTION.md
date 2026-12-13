# Friction log

Problems met while getting `just build` and
`CARDANO_INIT_REQUIRE_DEVNET=1 just test` to pass on a freshly generated
project (`cardano-init 0.6.1 --contracts-library --devnet yaci`), with their
symptoms, causes, impact and remedies. The build machine was an Apple silicon
Mac. All work ran in an Ubuntu 26.04 arm64 container (Apple `container`), with
Docker inside it.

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

The lockfiles `off-chain/package-lock.json` and `on-chain/aiken.lock` are committed, and
`off-chain/package.json` uses exact versions instead of ranges.

## Entries

### 1. cardano-init commits the root `.env`

Symptom: the generated project commits the root `.env`.

Impact: none. This is by design: the file connects the components and holds
only `CARDANO_NETWORK` and empty endpoint URLs. Secrets go in the ignored
`off-chain/.env`.

Remedy: none needed. The file is left exactly as generated.

### 2. First push rejected with GH007 (private email)

Symptom: `git push` was rejected with GH007.

Cause: the commit used the account's private email address, and the GitHub
account blocks pushes that expose it.

Remedy: re-authored the commit with the account's `users.noreply.github.com`
address. The tree hash was the same before and after
(`3f7699b35711f3a70d7c182cdfdac34d0faf7660`), so the content did not change.

### 3. The Yaci DevKit npm CLI has no Linux arm64 build

Symptom: `npm install -g @bloxbean/yaci-devkit` gives no usable `yaci-devkit`
on Linux arm64.

Cause: version 0.12.0 depends only on `@bloxbean/yaci-devkit-linux-x64` and
`@bloxbean/yaci-devkit-macos-arm64`; no Linux arm64 package is published.

Impact: no devnet, so no `just dev` and no devnet tests, on Linux arm64.

Remedy: a local shim, `/usr/local/bin/yaci-devkit`, kept outside the repo. It
runs the same yaci-cli 0.12.0 from its arm64 Docker image, pinned by digest,
and removes the container when it exits or is signalled (the devnet test script
stops it with a signal to its process group). It also mounts a one-line
`node.properties` (see entry 5).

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

`just clean` in `devnet/` targets the npm CLI's PID file and `~/.yaci-cli/`,
so it does not stop the shim's container; use `docker rm -f yaci-devnet` if one
is left behind. The shim shows up in `ps` as `bash`, not `yaci-devkit`.

Later, the repository's CI (`.github/workflows/ci.yml`) used the stock npm CLI
on x86-64 Linux, so the tests run with both: the shim here, the stock CLI there.

### 4. The Yaci Docker image's default entrypoint fails under `sh`

Symptom: run with its default entrypoint (`sh /app/yaci-cli.sh`), the image
fails before yaci-cli starts.

Cause: the script does not work under `sh`.

Remedy: the shim uses `--entrypoint /app/yaci-cli` to run the native binary
directly.

### 5. Devnet faucet fails with HTTP 500 "Topup failed" (arm64 Docker image only)

Symptom: with the image run as-is, the chain and indexer came up, but every
faucet call (`POST /local-cluster/api/addresses/topup`) returned HTTP 500
"Topup failed". yaci-cli also logged "Plutus cost models update failed: null"
at startup.

Impact: `devnet-test.sh` timed out after 150 s ("Devnet did not become ready").

Cause: without a `node.properties`, the image runs the Haskell cardano-node
11.0.1 on its own. That node ignores the PlutusV2 cost model at the top level
of the Alonzo genesis, so the live protocol parameters held only PlutusV1 and
PlutusV3. yaci-cli's transaction builder
(`LocalProtocolParamSupplier.cborToCostModel`) then threw a
NullPointerException for the missing PlutusV2 entry on every transaction, the
faucet's included. The npm CLI ships a `config/node.properties` with
`nodeMode=companion` (Yano bootstraps the chain, then the Haskell node takes
over); the Docker image has no such file.

Remedy: the shim mounts a `node.properties` with `nodeMode=companion`, as the
npm CLI does. The protocol parameters then hold PlutusV1, PlutusV2 and
PlutusV3, the cost-model proposal succeeds and the faucet answers "Topup
successful". Nothing in the repo changed.

### 6. x86-64 container under Apple's x86 translation: tried and abandoned

Symptom: in an x86-64 Linux container under Apple's x86 translation, tried in
order to use the stock npm CLI, the CLI worked, but GNU tar 1.35 failed with
"Function not implemented" and Aiken v1.1.24 (x86-64) died with "Illegal
instruction" while compiling stdlib.

Cause: the translation layer does not support some system calls and CPU
instructions.

Remedy: went back to the native arm64 container with the shim (entries 3–5).

### 7. The generator defaults to preview and has no preprod flag

Symptom: `cardano-init` writes `CARDANO_NETWORK=preview` and has no option to
generate for preprod.

Impact: none for the tests, which all run on the local devnet. Changing network
means editing `.env` by hand.

Remedy: none needed.

### 8. On-chain library v0.1.0 versus off-chain package 0.2.0

Symptom: the generator pins `input-output-hk/contracts-library-aiken` v0.1.0 on
chain and `@contracts-library/meshjs` 0.2.0 off chain, although
`on-chain/aiken.toml` says to bump them together.

Cause: the two packages are versioned separately, and the off-chain package
ships the Settings validator precompiled.

Impact: none seen. All tests passed with this pair, including the devnet
integration test that launches Settings and redeems a gift card.

Remedy: both were first kept as generated. The pin later moved to v0.2.0, the
latest released ContractsLibrary version, on chain and off chain.

### 9. `.yaci-devnet.log` was not ignored

Symptom: `devnet/scripts/devnet-test.sh` writes `devnet/.yaci-devnet.log`,
which the generated `.gitignore` did not cover.

Impact: the log contains devnet wallet keys and could have been committed.

Remedy: added `.yaci-devnet.log` to `.gitignore`.

### 10. Generated blueprints showed as untracked

Symptom: after `just build`, `blueprint/plutus.json` and `on-chain/plutus.json`
appeared as untracked files.

Cause: they are build output. The project treats `blueprint/plutus.json` as a
build artifact that consumers must cope without, and `just clean` deletes both.

Remedy: added both paths to `.gitignore` instead of committing them.
`just build` regenerates them, and `just test` rebuilds them first.

### 11. Harmless startup errors from the Yaci image

Symptom: yaci-cli prints "Node version is not set … download.properties",
"Failed to download any yaci-store native variant" and "Yano version/tag is not
set".

Impact: none; the devnet starts normally. The image has no
`download.properties`, but it already bundles the node, Yaci Store and Yano,
so nothing needs downloading.

Remedy: none needed.

### 12. The devnet test is slow

Symptom: a full `CARDANO_INIT_REQUIRE_DEVNET=1 just test` took about 7
minutes, about 6 of them in the off-chain devnet integration test.

Cause: besides devnet startup, the test waits for the Settings proposal's
`applyAfter` time before applying it.

Remedy: none; this is expected.

### 13. Yaci Store stalls on account queries, faucet races, and heavy-load epoch boundaries

Symptom: the off-chain lifecycle test sometimes hung until its 660 s timeout
without saying where, failed while funding wallets with back-to-back faucet
top-ups, or stalled at an epoch boundary under heavy CPU load.

Cause: Yaci Store serves `GET /accounts/{stake}` through a node local-state
query that now and then hangs or returns HTTP 500 ("Current state [Idle]
doesn't support this message"), while the very next request succeeds in
~100 ms. MeshJS's `YaciProvider` sets no HTTP timeout, so one hung request
stalled the whole test. The faucet also fails if a second top-up is requested
before the indexer sees the first, and under heavy CPU load the indexer itself
can freeze at an epoch boundary.

Remedy, kept entirely in `off-chain/src/account.integration.test.ts` (product
code unchanged): each lifecycle phase runs as a timed `step` with progress
logging, and polls with a 15 s timeout per attempt, retrying any error or
timeout until the step's deadline and reporting the last value or error on
failure. Wallet top-ups run one at a time, each waiting until the previous one
is indexed, and Settings proposals use a 30 s TTL. Indexer freezes under heavy
CPU load remain a Yaci Store limitation. `just dev` now reports these freezes,
and `just devnet-recover-store` restarts the indexer.

Later, the CLI's `waitForTx` and `waitUntil` in `off-chain/src/node.ts` also
gave each attempt its own timeout and retry, so a stalled request no longer
hangs a command.

Later still, step 8's 404 timeout was caught live: `yaci-store-n2c` froze at
epoch 5 slot 59 (`h188`) during step 7 and never recovered, while
`cardano-node` went on and mined the withdrawal. The suspected trigger is the
test polling `GET /accounts/{stake}` (a local-state query) across epoch
boundaries. Step 7 now first waits on `blocks/latest` until the reward epoch;
three runs in a row passed, which does not prove the fix.

The browser also saw one such HTTP 500 on a script account during a devnet
refresh that queried the wallet stake key at nearly the same time. On local
Yaci, the UI now requests wallet delegation only after the required reads
succeed and find no Vigil account. This avoids redundant, overlapping reads
within a refresh, not all concurrent queries to Yaci. The same failure
recurred after deposit, leaving the account unavailable until the next poll.

Vite's local Yaci proxy now retries a script-account GET once after 200 ms
only for the observed HTTP 500 `Idle` rejection of a
`DelegationsAndRewardAccountsQuery` for `type=Script`. Yaci sends plain text
under a JSON content type. The proxy logs the retry without the credential
and returns the second response even if it fails. This is a devnet workaround,
not a fix for Yaci's query state.

Separately, on any network, a withdrawal or close built in one epoch and
submitted in the next is rejected (`ConwayIncompleteWithdrawals`,
`StakeKeyHasNonZeroAccountBalanceDELEG`). Steps 8–9 rebuild and resubmit when
that happens, and the CLI says so.

### 14. Public Koios omits `Access-Control-Allow-Origin` on data responses

Symptom: in a real browser, every Koios request from `frontend/` failed with
status 0 ("Failed to fetch") against `https://preprod.koios.rest/api/v1` and
`https://api.koios.rest/api/v1`, while `curl` and Node succeeded (checked
10 Dec 2026).

Cause: public Koios answers `OPTIONS` preflights with
`access-control-allow-origin: *`, but leaves `access-control-allow-origin` off
the actual `GET` and `POST` responses (sending only `vary: Origin`,
`access-control-allow-headers` and `access-control-allow-methods`), so
browsers reject them.

Impact: the web app cannot use public Koios directly from a browser.

Remedy: added `/koios/{mainnet,preprod,preview}` proxy entries to
`server.proxy` and `preview.proxy` in `frontend/vite.config.ts` (forwarding
`Authorization` when a token is set). In a browser,
`frontend/src/api/provider.ts` sends empty or public Koios URLs through
`${location.origin}/koios/${network}`; custom URLs and Node or Vitest runs are
unchanged. A static deployment needs Blockfrost, a Koios endpoint with CORS,
or its own proxy.

### 15. Public Koios preprod is several servers that do not agree

Symptom: while deploying to preprod through `https://preprod.koios.rest/api/v1`
(10 Dec 2026), about one call in three failed. A transaction built right after
another was rejected with
`All inputs are spent. Transaction has probably already been included`; a
funded wallet had "no UTxOs"; the Settings UTxO was "not found" seconds after
`status` had shown it; a submit failed with
`TxSubmitFail … Network.Socket.connect … does not exist`; and one command
printed only `{}`.

Cause: the name is served by several instances. Repeated `GET /tip` calls
returned tips about 20 blocks (six and a half minutes) apart, so a read can
land on a server that has not seen the previous transaction, and one instance
had a broken submit backend. The `{}` comes from MeshJS 2.0.1: its providers
`JSON.stringify` a non-HTTP error, which gives `{}`, and throw that string.

Impact: every step succeeded within one to three tries a few seconds apart,
and no rejected transaction was ever half-applied.

Remedy: the CLI now gives the empty error a message, and a confirmed
transaction is never shown as pending again. In the web app, read and build
errors from stale or broken nodes still report provider trouble. After signing,
the app submits through the wallet first, falls back to the provider with the
same signed bytes, and treats transient or backend failures as an unknown
outcome, tracking the hash on chain instead of claiming "nothing was sent".
When a submit says inputs are already spent, the app first looks up the signed
transaction's hash, keeps tracking any hash already recorded as uncertain, and
otherwise says the transaction was not accepted and asks the user to check
recent wallet activity ([ADR 0014](adr/0014-post-sign-three-outcomes.md)).

A Blockfrost project, a Koios token on a single instance, or a Demeter port
avoids the problem. Demeter was run with a real key on 11 December 2026; the
figures are in [ADR 0015](adr/0015-web-app-chain-providers.md).

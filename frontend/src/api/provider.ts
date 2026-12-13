// Browser provider configuration (stored in localStorage only; never logs keys).
import { BlockfrostProvider, KoiosProvider, YaciProvider } from '@meshsdk/core'
import {
  blockfrostPoolSource,
  demeterUrl,
  isValidDemeterApiKey,
  koiosPoolSource,
  type MetadataLabelSource,
  type PoolSource,
  simulatorPoolSource,
  type VigilProvider,
} from 'vigil-off-chain'
import {
  EPOCH_REWARD_CHANGED,
  type Network,
  REVIEW_EXPIRED,
  SUBMIT_UNCERTAIN,
  TX_REJECTED,
} from './types'
import { hasDevnetProxy, isLocalDevnetUrl } from './devnetEnv'

export { isLocalDevnetUrl }

export const PROVIDER_STORAGE_KEY = 'vigil.provider.v1'

export type ProviderConfig =
  | { kind: 'demeter'; apiKey: string }
  | { kind: 'blockfrost'; projectId: string }
  | { kind: 'koios'; url?: string; token?: string }
  | { kind: 'blockfrost-url'; url: string }
  | { kind: 'yaci'; url: string }

export const KOIOS_PUBLIC_URLS: Record<Network, string> = {
  mainnet: 'https://api.koios.rest/api/v1',
  preprod: 'https://preprod.koios.rest/api/v1',
  preview: 'https://preview.koios.rest/api/v1',
}

const KOIOS_NETWORK_BY_URL: Record<string, 'api' | 'preprod' | 'preview'> = {
  'https://api.koios.rest/api/v1': 'api',
  'https://preprod.koios.rest/api/v1': 'preprod',
  'https://preview.koios.rest/api/v1': 'preview',
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

declare const __VIGIL_ROOT_INDEXER_URL__: string | undefined
declare const __VIGIL_DEVNET_SERVICE_URL__: string | undefined

export interface EnvLike {
  VITE_INDEXER_URL?: string
  VITE_DEMETER_API_KEY?: string
  VITE_BLOCKFROST_PROJECT_ID?: string
  VITE_BLOCKFROST_URL?: string
  VITE_KOIOS_URL?: string
  VITE_KOIOS_TOKEN?: string
}

export function isLocalDevnetProvider(
  config: ProviderConfig | null,
  origin: string | undefined = browserOrigin(),
  devnetProxy: boolean = hasDevnetProxy(),
): config is { kind: 'yaci'; url: string } {
  return config?.kind === 'yaci' && isLocalDevnetUrl(config.url, origin, devnetProxy)
}

function rootIndexerUrlFromBuild(): string {
  try {
    return typeof __VIGIL_ROOT_INDEXER_URL__ === 'string' ? __VIGIL_ROOT_INDEXER_URL__.trim() : ''
  } catch {
    return ''
  }
}

export function devnetServiceUrlFromEnv(
  origin: string | undefined = browserOrigin(),
): string | null {
  try {
    const raw = typeof __VIGIL_DEVNET_SERVICE_URL__ === 'string' ? __VIGIL_DEVNET_SERVICE_URL__.trim().replace(/\/+$/, '') : ''
    if (!raw) return null
    if (raw.startsWith('/')) {
      return origin ? `${origin}${raw}` : null
    }
    return raw
  } catch {
    // not defined (e.g. direct Vitest run)
  }
  return null
}

export interface RateLimitRetryOptions {
  /** Backoff delays in ms after rate limits or gateway failures (default [1_000, 2_000, 4_000]). */
  delaysMs?: readonly number[]
  /** Optional custom sleep for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Optional clock for HTTP-date Retry-After headers. */
  now?: () => number
}

export const RATE_LIMIT_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000]
const MAX_RETRY_AFTER_MS = 30_000

function browserStorage(): StorageLike | undefined {
  return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : undefined
}

export function validateDemeterKey(raw: string): string | null {
  const key = raw.trim()
  if (!key) return 'Enter a Demeter API key.'
  if (!isValidDemeterApiKey(key)) {
    return 'Paste the API key from your Demeter port.'
  }
  return null
}

export function loadStoredProvider(storage: StorageLike | undefined = browserStorage()): ProviderConfig | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(PROVIDER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ProviderConfig> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.kind === 'demeter' && typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
      return { kind: 'demeter', apiKey: parsed.apiKey.trim() }
    }
    if (parsed.kind === 'blockfrost' && typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
      return { kind: 'blockfrost', projectId: parsed.projectId.trim() }
    }
    if (parsed.kind === 'koios') {
      const url = typeof parsed.url === 'string' && parsed.url.trim() ? parsed.url.trim() : undefined
      const token = typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : undefined
      return { kind: 'koios', url, token }
    }
    if (parsed.kind === 'blockfrost-url' && typeof parsed.url === 'string' && parsed.url.trim()) {
      return { kind: 'blockfrost-url', url: parsed.url.trim() }
    }
    // `yaci` is joined only through the root `.env` (or VITE_INDEXER_URL), never localStorage.
    return null
  } catch {
    return null
  }
}

export function saveStoredProvider(
  config: ProviderConfig,
  storage: StorageLike | undefined = browserStorage(),
): void {
  storage?.setItem(PROVIDER_STORAGE_KEY, JSON.stringify(config))
}

export function saveDemeterKey(raw: string): string | null {
  const apiKey = raw.trim()
  const error = validateDemeterKey(apiKey)
  if (!error) saveStoredProvider({ kind: 'demeter', apiKey })
  return error
}

export function clearStoredProvider(storage: StorageLike | undefined = browserStorage()): void {
  storage?.removeItem(PROVIDER_STORAGE_KEY)
}

// Precedence: local devnet first (matches off-chain; reads VITE_INDEXER_URL or root ../.env INDEXER_URL),
// then Demeter (preferred public browser provider), then Blockfrost, Blockfrost URL, and Koios.
export function loadEnvProvider(env?: EnvLike): ProviderConfig | null {
  const resolvedEnv = env ?? (import.meta.env as EnvLike)
  const explicitIndexer = (resolvedEnv.VITE_INDEXER_URL ?? '').trim()
  const indexerUrl = explicitIndexer || (env === undefined ? rootIndexerUrlFromBuild() : '')
  if (indexerUrl) return { kind: 'yaci', url: indexerUrl }
  const demeterKey = (resolvedEnv.VITE_DEMETER_API_KEY ?? '').trim()
  if (demeterKey) return { kind: 'demeter', apiKey: demeterKey }
  const projectId = (resolvedEnv.VITE_BLOCKFROST_PROJECT_ID ?? '').trim()
  if (projectId) return { kind: 'blockfrost', projectId }
  const bfUrl = (resolvedEnv.VITE_BLOCKFROST_URL ?? '').trim()
  if (bfUrl) return { kind: 'blockfrost-url', url: bfUrl }
  const koiosUrl = (resolvedEnv.VITE_KOIOS_URL ?? '').trim()
  const koiosToken = (resolvedEnv.VITE_KOIOS_TOKEN ?? '').trim()
  if (koiosUrl || koiosToken) {
    return { kind: 'koios', url: koiosUrl || undefined, token: koiosToken || undefined }
  }
  return null
}

export function resolveProvider(
  storage: StorageLike | undefined = browserStorage(),
  env?: EnvLike,
): ProviderConfig | null {
  // Local devnet (INDEXER_URL in root .env or VITE_INDEXER_URL) wins over any
  // stored preprod provider in localStorage, matching off-chain precedence.
  const envProvider = loadEnvProvider(env)
  if (envProvider?.kind === 'yaci') return envProvider
  return loadStoredProvider(storage) ?? envProvider
}

export function providerLabel(config: ProviderConfig | null): string {
  if (!config) return 'Not configured'
  switch (config.kind) {
    case 'demeter': return 'Demeter'
    case 'blockfrost': return 'Blockfrost'
    case 'blockfrost-url': return 'Blockfrost (URL)'
    case 'koios': return 'Koios'
    case 'yaci': return 'Yaci devnet'
  }
}

const PROVIDER_HTTP_TIMEOUT_MS = 15_000

export const PROVIDER_TROUBLE_MESSAGE =
  'The provider answered with stale or broken data. Nothing was sent. Try again in a few seconds.'

export const DEVNET_UNREACHABLE_MESSAGE =
  'The devnet is not answering. Start it with `just dev`, then try again.'

export const RATE_LIMIT_MESSAGE =
  'The provider is limiting requests. Try again in a moment.'

export const RATE_LIMIT_BUILD_MESSAGE =
  'The provider is limiting requests. Nothing was sent. Try again in a moment.'

export const FUNDS_CHANGED_MESSAGE =
  "This transaction was not accepted because its inputs were already spent. Check your wallet's recent activity before trying again."

export const EPOCH_REWARD_CHANGED_MESSAGE =
  'Your rewards changed. Nothing was sent.'

export const RECLAIM_BALANCE_CHANGED_MESSAGE = 'Your balance changed. Review the new amount.'

export const REVIEW_EXPIRED_MESSAGE =
  'The figures were out of date. Nothing was sent.'

export function demeterAuthErrorMessage(network: Network): string {
  return `Demeter did not accept this key for ${network}.`
}

/** Only fixed, user-facing recovery messages belong on load-error cards. */
export function providerRecoveryMessage(message: string): string | undefined {
  for (const network of ['mainnet', 'preprod', 'preview'] as const) {
    const auth = demeterAuthErrorMessage(network)
    if (message === auth) return `${auth} Check the key in provider settings.`
  }
  if (hasHttpStatus(message, [401, 403])) return 'The chain provider denied access. Check provider settings.'
  if (message === RATE_LIMIT_MESSAGE || message === RATE_LIMIT_BUILD_MESSAGE) return RATE_LIMIT_MESSAGE
  if (message === DEVNET_UNREACHABLE_MESSAGE) return 'The devnet is not answering. Try again.'
  if (message === PROVIDER_TROUBLE_MESSAGE) return 'The provider returned data Vigil could not use. Try again.'
  return undefined
}

// Redact Demeter API keys sitting in hostnames (`<key>.cardano-<net>.<svc>.demeter.run`)
// and any bare `dmtr_...` token before text reaches the UI or console.
const DEMETER_HOST_KEY_RE =
  /(^|[^A-Za-z0-9_.-])([A-Za-z0-9_-]+)(\.cardano-[a-z0-9-]+\.[a-z0-9-]+\.demeter\.run\b)/gi
const DMTR_TOKEN_RE = /\bdmtr_[A-Za-z0-9_-]+/gi

/** Strip Demeter API keys (from hostnames or bare `dmtr_...` tokens) before text reaches the UI or console. */
export function redactSecrets(text: string): string {
  return text
    .replace(DEMETER_HOST_KEY_RE, '$1[redacted]$3')
    .replace(DMTR_TOKEN_RE, '[redacted]')
}

/** Extract a display-safe, secret-redacted message from any thrown value. */
export function safeErrorMessage(err: unknown): string {
  return redactSecrets(err instanceof Error ? err.message : String(err))
}

// Ledger errors when a reward withdrawal or deregistration fails because the rewards balance changed after building.
const EPOCH_REWARD_PATTERNS: readonly RegExp[] = [
  /ConwayIncompleteWithdrawals/i,
  /WithdrawalsNotInRewards/i,
  /StakeKeyHasNonZeroAccountBalanceDELEG/i,
]

// Patterns indicating a lagging, broken, or rate-limited provider node rather than a user error.
const PROVIDER_TROUBLE_PATTERNS: readonly RegExp[] = [
  /^\s*\{\s*\}\s*$/,
  /all inputs are spent/i,
  /already been included/i,
  /badinputsutxo/i,
  /network\.socket\.connect/i,
  /txsubmitfail[\s\S]*does not exist/i,
  /settings utxo not found/i,
  /no utxos? (?:are given|found|available|to spend)/i,
  /gave no utxo/i,
  /\b(?:http\s*)?(?:502|503|504)\b/i,
  /bad gateway|service unavailable|gateway time-?out/i,
  /\bpgrst\d+/i,
]

const UNREACHABLE_PATTERNS: readonly RegExp[] = [
  /failed to fetch/i,
  /fetch failed/i,
  /network error/i,
  /xmlhttprequest is not defined/i,
  /timed out|time-?out|signal is aborted|aborted/i,
  /econnrefused|enotfound|econnreset|etimedout/i,
]

const TIMEOUT_PATTERNS: readonly RegExp[] = [
  /timed out|time-?out|signal is aborted|aborted|etimedout|\b(?:http\s*)?504\b/i,
]

// Transient / broken backend failures that must never be mistaken for a ledger rejection.
const TRANSIENT_BACKEND_PATTERNS: readonly RegExp[] = [
  /network\.socket\.connect/i,
  /txsubmitfail[\s\S]*does not exist/i,
  /mempool(?: is)? full/i,
  /\b(?:http\s*)?(?:429|500|502|503|504)\b/i,
  /bad gateway|service unavailable|gateway time-?out|too many requests/i,
  /failed to fetch|fetch failed|err_network|econnrefused|enotfound|econnreset|etimedout/i,
  /timed out|time-?out|signal is aborted|aborted/i,
]

// Inputs-spent / already-included failures: a rejection on the first submit path,
// but evidence of a possible prior send when returned by the second path after a failed first path.
const INPUTS_SPENT_PATTERNS: readonly RegExp[] = [
  /\bBadInputsUTxO\b/,
  /all inputs are spent/i,
  /already been included/i,
]

// Recognisable Cardano Conway-era ledger predicate failure families (case-sensitive constructor names;
// deliberately never matches generic English words like "error", "failed", or "refused").
const LEDGER_REJECTION_PATTERNS: readonly RegExp[] = [
  // Top-level and era rule failure wrappers
  /\bApplyTxError\b/,
  /\bShelleyTxValidationError\b/,
  /\b(?:Conway|Babbage|Alonzo|Shelley)(?:Utxow|Utxo|Utxos|Certs|Cert|Deleg|Delpl|Delegs|Pool|GovCert|Gov|Ledger|Mempool|TxCert)(?:Pred)?Failure\b/,
  // Suffixed predicate failure families across UTXO, UTXOW, DELEG, POOL and CERTS
  // (camelCase prefix with at least one lowercase letter so all-caps words like MEMPOOL never match)
  /\b[A-Z][A-Za-z]*[a-z][A-Za-z]*UTxO\b/,
  /\b[A-Z][A-Za-z]*[a-z][A-Za-z]*UTXOW\b/,
  /\b[A-Z][A-Za-z]*[a-z][A-Za-z]*(?:DELEG|POOL|CERTS)\b/,
  // Non-suffixed Conway GOV / GOVCERT / CERTS constructors
  /\bConway(?:IncompleteWithdrawals|DRep[A-Za-z]+|Committee[A-Za-z]+|Treasury[A-Za-z]+|TxCert[A-Za-z]+)\b/,
  /\b(?:GovActionsDoNotExist|MalformedProposal|ProposalProcedureNetworkIdMismatch|TreasuryWithdrawalsNetworkIdMismatch|ProposalDepositIncorrect|DisallowedVoters|VotersDoNotExist|VotingOnExpiredGovAction|InvalidPrevGovActionId|ConflictingCommitteeUpdate|ExpirationEpochTooSmall|ZeroTreasuryWithdrawals|ProposalCantFollow|DisallowedProposalDuringBootstrap|DisallowedVotesDuringBootstrap|ProposalReturnAccountDoesNotExist|TreasuryWithdrawalReturnAccountsDoNotExist)\b/,
  // Non-suffixed UTXO / UTXOS / UTXOW / collateral / network / metadata / CBOR constructors
  /\bWrongNetwork(?:Withdrawal|InTxBody)?\b/,
  /\b(?:InsufficientCollateral|CollateralContainsNonADA|NoCollateralInputs|TooManyCollateralInputs|IncorrectTotalCollateralField)\b/,
  /\b(?:PlutusFailure|ValidationTagMismatch|CollectErrors|ExtraRedeemers|MissingRedeemers|PPViewHashesDontMatch|ScriptIntegrityHashMismatch)\b/,
  /\b(?:MissingRequiredSigners|MissingRequiredDatums|NotAllowedSupplementalDatums|UnspendableUTxONoDatumHash|MalformedScriptWitnesses|MalformedReferenceScripts|OutputBootAddrAttrsTooBig|OutsideForecast|BabbageNonDisjointRefInputs)\b/,
  /\b(?:MissingTxBodyMetadataHash|MissingTxMetadata|ConflictingMetadataHash|InvalidMetadata|DeserialiseFailure|WithdrawalsNotInRewards)\b/,
  // Node mempool inputs-spent phrasing (first path only; overridden on second path by isInputsSpentError)
  /all inputs are spent/i,
  /already been included/i,
]

function browserOrigin(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const origin = window.location?.origin
  return typeof origin === 'string' && /^https?:\/\//.test(origin) ? origin : undefined
}

export function koiosBaseUrl(
  config: Extract<ProviderConfig, { kind: 'koios' }>,
  network: Network,
  origin: string | undefined = browserOrigin(),
): string {
  const publicUrl = KOIOS_PUBLIC_URLS[network]
  const raw = (config.url ?? '').trim().replace(/\/+$/, '')
  // Route public Koios hosts through the local Vite proxy in a browser so CORS does not block data responses.
  if (origin && (!raw || raw === publicUrl)) {
    return `${origin}/koios/${network}`
  }
  return raw || publicUrl
}

export function yaciBaseUrl(
  config: Extract<ProviderConfig, { kind: 'yaci' }>,
  origin: string | undefined = browserOrigin(),
  devnetProxy: boolean = hasDevnetProxy(),
): string {
  const raw = config.url.trim().replace(/\/+$/, '')
  // Route localhost Yaci Store through the Vite dev proxy in a browser so remote
  // hosts (and localhost without CORS headers) reach it cleanly.
  if (
    devnetProxy &&
    origin &&
    (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(`${raw}/`) || raw === '/yaci-api')
  ) {
    return `${origin}/yaci-api`
  }
  return raw
}

export function blockfrostBaseUrl(
  config: Extract<ProviderConfig, { kind: 'demeter' | 'blockfrost' | 'blockfrost-url' | 'yaci' }>,
  network: Network,
  origin: string | undefined = browserOrigin(),
): string {
  if (config.kind === 'demeter') return demeterUrl(network, config.apiKey)
  if (config.kind === 'blockfrost') return `https://cardano-${network}.blockfrost.io/api/v0`
  if (config.kind === 'yaci') return yaciBaseUrl(config, origin)
  return config.url.replace(/\/+$/, '')
}

/** Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into clamped ms, or null if invalid. */
export function parseRetryAfterMs(headerValue: unknown, nowMs = Date.now()): number | null {
  if (headerValue === undefined || headerValue === null) return null
  const raw = Array.isArray(headerValue) ? String(headerValue[0] ?? '') : String(headerValue)
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed)
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(Math.round(secs * 1000), MAX_RETRY_AFTER_MS)
    }
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - nowMs), MAX_RETRY_AFTER_MS)
  }
  return null
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** True when a request is a read or tx evaluation that may be safely retried on HTTP 429 (never tx submit). */
export function isRetryableRateLimitRequest(method?: string, url?: string): boolean {
  const u = (url ?? '').toLowerCase()
  if (u.includes('tx/submit') || u.includes('submittx')) return false
  const m = (method ?? 'get').toLowerCase()
  if (m === 'get' || m === 'head') return true
  if (m === 'post') {
    return (
      u.includes('utils/txs/evaluate') ||
      u.includes('account_info') ||
      u.includes('account_rewards') ||
      u.includes('address_info') ||
      u.includes('address_utxos') ||
      u.includes('pool_info') ||
      u.includes('tx_info') ||
      u.includes('tx_utxos') ||
      u.includes('tx_metadata') ||
      u.includes('ogmios')
    )
  }
  return false
}

// A gateway failure can follow a successful write. Only GETs may retry it;
// the extra read-only methods allowed for rate limits apply to 429 alone.
function shouldRetryResponse(status: number | undefined, method?: string, url?: string): boolean {
  const gateway = status === 502 || status === 503 || status === 504
  return (status === 429 || (gateway && method?.toLowerCase() === 'get')) && isRetryableRateLimitRequest(method, url)
}

/** Retry eligible reads with bounded backoff, honouring `Retry-After`. */
export function createRetryFetch(
  fetchImpl: typeof fetch,
  options?: RateLimitRetryOptions,
): typeof fetch {
  const delays = options?.delaysMs ?? RATE_LIMIT_RETRY_DELAYS_MS
  const sleep = options?.sleep ?? defaultSleep
  const now = options?.now ?? Date.now

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
    const signal = init?.signal ?? undefined

    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(input, init)
      if (attempt >= delays.length || !shouldRetryResponse(res.status, method, url)) {
        return res
      }
      const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after'), now())
      const waitMs = retryAfter ?? delays[attempt]!
      await sleep(waitMs, signal)
    }
  }) as typeof fetch
}

type AxiosLike = {
  defaults?: { timeout?: number; headers?: Record<string, unknown> }
  interceptors?: {
    response?: {
      use: (
        onFulfilled: (res: unknown) => unknown,
        onRejected: (err: unknown) => Promise<unknown>,
      ) => unknown
    }
  }
  get?: (...args: unknown[]) => Promise<unknown>
  post?: (...args: unknown[]) => Promise<unknown>
  request?: (config: Record<string, unknown>) => Promise<unknown>
}

function getHeaderCaseInsensitive(headers: unknown, name: string): unknown {
  if (!headers || typeof headers !== 'object') return undefined
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

function makeStatusError(status: number): Error & { status: number } {
  return Object.assign(new Error(`HTTP ${status}`), { status })
}

function installProviderHttpGuards(
  provider: VigilProvider,
  options?: RateLimitRetryOptions,
  timeoutMs = PROVIDER_HTTP_TIMEOUT_MS,
): void {
  const axiosInstance = (provider as unknown as { _axiosInstance?: AxiosLike })._axiosInstance
  if (!axiosInstance) return
  if (axiosInstance.defaults) axiosInstance.defaults.timeout = timeoutMs

  const delays = options?.delaysMs ?? RATE_LIMIT_RETRY_DELAYS_MS
  const sleep = options?.sleep ?? defaultSleep
  const now = options?.now ?? Date.now

  axiosInstance.interceptors?.response?.use(
    (res) => res,
    async (error: unknown) => {
      const errObj = error as {
        config?: Record<string, unknown> & { method?: string; url?: string; __vigilRetryCount?: number }
        response?: { status?: number; headers?: Record<string, unknown> }
      }
      const status = errObj?.response?.status
      const cfg = errObj?.config
      if (
        cfg &&
        typeof axiosInstance.request === 'function' &&
        shouldRetryResponse(status, cfg.method, cfg.url)
      ) {
        const attempt = typeof cfg.__vigilRetryCount === 'number' ? cfg.__vigilRetryCount : 0
        if (attempt < delays.length) {
          cfg.__vigilRetryCount = attempt + 1
          const retryAfter = parseRetryAfterMs(
            getHeaderCaseInsensitive(errObj.response?.headers, 'retry-after'),
            now(),
          )
          const waitMs = retryAfter ?? delays[attempt]!
          await sleep(waitMs)
          return axiosInstance.request(cfg)
        }
      }
      return Promise.reject(error)
    },
  )

  // MeshJS BlockfrostProvider.fetchAddressUTxOs catches all errors and returns [];
  // wrap each call with its own scoped axios getter so concurrent calls for the same
  // address each surface their own 401/403/429 failure while 404 still returns [].
  if (provider instanceof BlockfrostProvider && typeof axiosInstance.get === 'function') {
    const origFetchAddressUTxOs = BlockfrostProvider.prototype.fetchAddressUTxOs
    const boundGet = axiosInstance.get.bind(axiosInstance)
    provider.fetchAddressUTxOs = async (address: string, asset?: string) => {
      let fatal: Error | null = null
      const scopedAxios = Object.create(axiosInstance) as AxiosLike
      scopedAxios.get = (...args: unknown[]) =>
        boundGet(...args).catch((err: unknown) => {
          const status = (err as { response?: { status?: number } })?.response?.status
          if (status === 401 || status === 403 || status === 429) {
            fatal = makeStatusError(status)
          }
          throw err
        })
      const scopedProvider = Object.create(provider) as BlockfrostProvider
      ;(scopedProvider as unknown as { _axiosInstance: AxiosLike })._axiosInstance = scopedAxios
      const result = await origFetchAddressUTxOs.call(scopedProvider, address, asset)
      if (fatal !== null) throw fatal
      return result
    }
  }
}

/** Mesh can turn failed address reads into []. Both account and local wallet
 * balances must distinguish that from a verified empty address. */
export async function fetchVerifiedAccountUtxos(provider: VigilProvider, address: string) {
  const proto: VigilProvider | null = provider instanceof BlockfrostProvider ? BlockfrostProvider.prototype
    : provider instanceof YaciProvider ? YaciProvider.prototype
    : provider instanceof KoiosProvider ? KoiosProvider.prototype : null
  const axios = (provider as unknown as { _axiosInstance?: AxiosLike })._axiosInstance
  const koios = provider instanceof KoiosProvider
  const method = koios ? 'post' : 'get'
  const request = axios?.[method]?.bind(axios)
  if (!proto || !axios || !request) {
    return provider.fetchAddressUTxOs(address).catch((e) => {
      if (hasHttpStatus(e, [404])) return []
      throw e
    })
  }
  const scopedAxios = Object.create(axios) as AxiosLike
  let failure: { reason: unknown } | undefined
  let expectedUtxos = 0
  scopedAxios[method] = async (...args) => {
    const url = args[0]
    const queryingAddress = koios ? url === 'address_info' : typeof url === 'string' && url.startsWith(`addresses/${address}/utxos?`)
    try {
      const response = await request(...args) as { status?: number; data?: unknown }
      if (queryingAddress) {
        if (!Array.isArray(response.data) ||
            (response.status !== 200 && !(provider instanceof BlockfrostProvider && response.status === 202))) {
          throw new Error(PROVIDER_TROUBLE_MESSAGE)
        }
        // One decoded output per row, including every page. Koios groups outputs by address.
        if (koios) {
          for (const row of response.data) {
            if (!Array.isArray(row?.utxo_set)) throw new Error(PROVIDER_TROUBLE_MESSAGE)
            expectedUtxos += row.utxo_set.length
          }
        } else expectedUtxos += response.data.length
      }
      return response
    } catch (e) {
      // An initial 404 means an unused address for Blockfrost-shaped endpoints;
      // failure after a page of UTxOs is not evidence of an empty address.
      if (!(queryingAddress && !koios && url === `addresses/${address}/utxos?page=1` && hasHttpStatus(e, [404]))) {
        failure = { reason: e }
      }
      throw e
    }
  }
  const scopedProvider = Object.create(provider) as typeof provider
  ;(scopedProvider as unknown as { _axiosInstance: AxiosLike })._axiosInstance = scopedAxios
  const utxos = await proto.fetchAddressUTxOs.call(scopedProvider, address)
  if (failure) throw failure.reason
  // Mesh also swallows decoding errors, e.g. a failed reference-script lookup.
  if (utxos.length !== expectedUtxos) throw new Error(PROVIDER_TROUBLE_MESSAGE)
  return utxos
}

export async function readAddressLovelace(provider: VigilProvider, address: string): Promise<bigint> {
  const utxos = await fetchVerifiedAccountUtxos(provider, address)
  return utxos.reduce((sum, u) => {
    const amount = u.output?.amount
    const quantity = Array.isArray(amount) ? amount.find((a) => a?.unit === 'lovelace')?.quantity : undefined
    if (quantity == null || !/^\d+$/.test(quantity)) throw new Error(PROVIDER_TROUBLE_MESSAGE)
    return sum + BigInt(quantity)
  }, 0n)
}

export function createChainProvider(
  config: ProviderConfig,
  network: Network,
  origin: string | undefined = browserOrigin(),
  retryOptions?: RateLimitRetryOptions,
): VigilProvider {
  if (config.kind === 'yaci') {
    const provider = new YaciProvider(yaciBaseUrl(config, origin))
    installProviderHttpGuards(provider, retryOptions)
    return provider
  }
  if (config.kind === 'demeter') {
    const provider = new BlockfrostProvider(demeterUrl(network, config.apiKey))
    installProviderHttpGuards(provider, retryOptions)
    return provider
  }
  if (config.kind === 'blockfrost') {
    if (!config.projectId.startsWith(network)) {
      throw new Error(`Blockfrost project id must match network "${network}".`)
    }
    const provider = new BlockfrostProvider(config.projectId)
    installProviderHttpGuards(provider, retryOptions)
    return provider
  }
  if (config.kind === 'blockfrost-url') {
    const provider = new BlockfrostProvider(config.url)
    installProviderHttpGuards(provider, retryOptions)
    return provider
  }
  const url = koiosBaseUrl(config, network, origin)
  const publicNet = KOIOS_NETWORK_BY_URL[url]
  let provider: KoiosProvider
  if (publicNet) {
    provider = config.token ? new KoiosProvider(publicNet, config.token) : new KoiosProvider(publicNet)
  } else if (config.token) {
    const KoiosUrlCtor = KoiosProvider as unknown as new (baseUrl: string, token: string) => KoiosProvider
    provider = new KoiosUrlCtor(url, config.token)
  } else {
    provider = new KoiosProvider(url)
    // MeshJS 2.0.1 sends `Authorization: Bearer undefined` on custom-URL KoiosProvider without token.
    const headers = (
      provider as unknown as { _axiosInstance?: { defaults?: { headers?: Record<string, unknown> } } }
    )._axiosInstance?.defaults?.headers
    if (headers?.Authorization === 'Bearer undefined') {
      delete headers.Authorization
    }
  }
  installProviderHttpGuards(provider, retryOptions)
  return provider
}

export function createBrowserPoolSource(
  config: ProviderConfig,
  network: Network,
  fetchImpl?: typeof fetch,
  origin: string | undefined = browserOrigin(),
  retryOptions?: RateLimitRetryOptions,
  devnetServiceUrl?: string | null,
): PoolSource | null {
  const wrappedFetch = createRetryFetch(fetchImpl ?? globalThis.fetch, retryOptions)
  if (config.kind === 'yaci') {
    const svc = devnetServiceUrl ?? devnetServiceUrlFromEnv(origin)
    return svc ? simulatorPoolSource(svc, { fetch: wrappedFetch }) : null
  }
  if (config.kind === 'koios') {
    return koiosPoolSource(koiosBaseUrl(config, network, origin), config.token, { network, fetch: wrappedFetch })
  }
  if (config.kind === 'blockfrost') {
    return blockfrostPoolSource(blockfrostBaseUrl(config, network), config.projectId, {
      network,
      fetch: wrappedFetch,
    })
  }
  return blockfrostPoolSource(blockfrostBaseUrl(config, network), undefined, { network, fetch: wrappedFetch })
}

export function createBrowserMetadataSource(
  config: ProviderConfig,
  network: Network,
  origin: string | undefined = browserOrigin(),
): MetadataLabelSource {
  if (config.kind === 'yaci') return { kind: 'yaci', url: yaciBaseUrl(config, origin) }
  if (config.kind === 'koios') {
    return { kind: 'koios', url: koiosBaseUrl(config, network, origin), token: config.token }
  }
  if (config.kind === 'blockfrost') {
    return {
      kind: 'blockfrost',
      url: blockfrostBaseUrl(config, network),
      projectId: config.projectId,
    }
  }
  return { kind: 'blockfrost', url: blockfrostBaseUrl(config, network) }
}

function unwrapJsonObject(s: string): Record<string, unknown> | null {
  const trimmed = s.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function hasHttpStatus(err: unknown, codes: readonly number[]): boolean {
  const wanted = new Set(codes)
  const codePattern = new RegExp(`\\b(?:HTTP|status(?:\\s+code)?)\\s+(?:${codes.join('|')})\\b`, 'i')
  const want429 = wanted.has(429)
  const seen = new Set<unknown>()
  const queue: unknown[] = [err]

  while (queue.length > 0) {
    const cur = queue.shift()
    if (cur === undefined || cur === null) continue
    if (typeof cur === 'object') {
      if (seen.has(cur)) continue
      seen.add(cur)
    }
    if (typeof cur === 'string') {
      if (codePattern.test(cur)) return true
      if (want429 && /\btoo many requests\b/i.test(cur)) return true
      const parsed = unwrapJsonObject(cur)
      if (parsed) {
        queue.push(parsed)
        continue
      }
      // Handle prefixes like `script evaluation failed: {"status":429,...}` from MeshJS TxBuildError.
      const braceIdx = cur.indexOf('{')
      if (braceIdx > 0) {
        const tail = unwrapJsonObject(cur.slice(braceIdx))
        if (tail) queue.push(tail)
      }
      continue
    }
    if (cur instanceof Error) {
      const statusProp = (cur as { status?: unknown }).status
      if (typeof statusProp === 'number' && wanted.has(statusProp)) return true
      if (cur.message) queue.push(cur.message)
      if (cur.cause !== undefined) queue.push(cur.cause)
      continue
    }
    if (typeof cur === 'object') {
      const rec = cur as {
        status?: unknown
        status_code?: unknown
        response?: { status?: unknown; data?: unknown }
        data?: unknown
        message?: unknown
        info?: unknown
        cause?: unknown
      }
      if (typeof rec.status === 'number' && wanted.has(rec.status)) return true
      if (typeof rec.status_code === 'number' && wanted.has(rec.status_code)) return true
      if (typeof rec.response?.status === 'number' && wanted.has(rec.response.status)) return true
      if (rec.response?.data !== undefined) queue.push(rec.response.data)
      if (rec.data !== undefined) queue.push(rec.data)
      if (rec.message !== undefined) queue.push(rec.message)
      if (rec.info !== undefined) queue.push(rec.info)
      if (rec.cause !== undefined) queue.push(rec.cause)
    }
  }
  return false
}

function collectErrorTexts(err: unknown): string[] {
  const texts: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = err
  for (let depth = 0; depth < 6 && cur !== undefined && cur !== null && !seen.has(cur); depth++) {
    seen.add(cur)
    if (typeof cur === 'string') {
      texts.push(cur)
      break
    }
    if (cur instanceof Error) {
      if (cur.message) texts.push(cur.message)
      cur = cur.cause
      continue
    }
    if (typeof cur === 'object') {
      const rec = cur as {
        status?: unknown
        status_code?: unknown
        response?: { status?: unknown; data?: unknown }
        message?: unknown
        info?: unknown
        data?: unknown
        cause?: unknown
      }
      if (typeof rec.status === 'number') texts.push(`HTTP ${rec.status}`)
      if (typeof rec.status_code === 'number') texts.push(`HTTP ${rec.status_code}`)
      if (typeof rec.response?.status === 'number') texts.push(`HTTP ${rec.response.status}`)
      if (typeof rec.response?.data === 'string') texts.push(rec.response.data)
      else if (rec.response?.data && typeof (rec.response.data as { message?: unknown }).message === 'string') {
        texts.push((rec.response.data as { message: string }).message)
      }
      if (typeof rec.data === 'string') texts.push(rec.data)
      else if (rec.data && typeof (rec.data as { message?: unknown }).message === 'string') {
        texts.push((rec.data as { message: string }).message)
      }
      if (typeof rec.message === 'string') texts.push(rec.message)
      if (typeof rec.info === 'string') texts.push(rec.info)
      if (texts.length === 0) {
        try {
          texts.push(JSON.stringify(cur))
        } catch {
          texts.push(String(cur))
        }
      }
      cur = rec.cause
      continue
    }
    texts.push(String(cur))
    break
  }
  return texts
}

/** True when a withdraw or close submit error came from the rewards balance changing after the tx was built. */
export function isEpochRewardSubmitError(err: unknown): boolean {
  return collectErrorTexts(err).some((t) => EPOCH_REWARD_PATTERNS.some((re) => re.test(t)))
}

/** True when an error came from a request timeout or abort. */
export function isTimeoutError(err: unknown): boolean {
  return collectErrorTexts(err).some((t) => TIMEOUT_PATTERNS.some((re) => re.test(t)))
}

/** True when an error indicates inputs are already spent or the tx was already included. */
export function isInputsSpentError(err: unknown): boolean {
  return collectErrorTexts(err).some((t) => INPUTS_SPENT_PATTERNS.some((re) => re.test(t)))
}

/** True when a submit error is recognisably a Cardano ledger rejection (not a transient/broken backend). */
export function isRecognisedLedgerRejection(err: unknown): boolean {
  if (hasHttpStatus(err, [401, 403, 429, 500, 502, 503, 504])) return false
  const texts = collectErrorTexts(err)
  if (texts.some((t) => TRANSIENT_BACKEND_PATTERNS.some((re) => re.test(t)))) return false
  if (texts.some((t) => EPOCH_REWARD_PATTERNS.some((re) => re.test(t)))) return true
  return texts.some((t) => LEDGER_REJECTION_PATTERNS.some((re) => re.test(t)))
}

/** Extract the innermost human-readable detail message from a nested provider, Blockfrost, or wallet error. */
export function extractErrorDetail(err: unknown): string {
  let cur: unknown = err
  const seen = new Set<unknown>()
  for (let depth = 0; depth < 8 && cur !== undefined && cur !== null; depth++) {
    if (typeof cur === 'object') {
      if (seen.has(cur)) break
      seen.add(cur)
    }
    if (cur instanceof Error) {
      if (cur.cause !== undefined && !seen.has(cur.cause)) {
        cur = cur.cause
        continue
      }
      const parsed = unwrapJsonObject(cur.message)
      if (parsed) {
        cur = parsed
        continue
      }
      return redactSecrets(cur.message)
    }
    if (typeof cur === 'string') {
      const parsed = unwrapJsonObject(cur)
      if (parsed) {
        cur = parsed
        continue
      }
      return redactSecrets(cur)
    }
    if (typeof cur === 'object') {
      const rec = cur as {
        response?: { data?: unknown }
        data?: unknown
        message?: unknown
        info?: unknown
        error?: unknown
        cause?: unknown
      }
      if (rec.response?.data !== undefined) {
        cur = rec.response.data
        continue
      }
      if (rec.data !== undefined) {
        cur = rec.data
        continue
      }
      if (typeof rec.message === 'string' && rec.message.trim()) {
        cur = rec.message
        continue
      }
      if (typeof rec.info === 'string' && rec.info.trim()) {
        cur = rec.info
        continue
      }
      if (typeof rec.error === 'string' && rec.error.trim()) {
        cur = rec.error
        continue
      }
      if (rec.cause !== undefined) {
        cur = rec.cause
        continue
      }
      try {
        return redactSecrets(JSON.stringify(cur))
      } catch {
        return redactSecrets(String(cur))
      }
    }
    return redactSecrets(String(cur))
  }
  return redactSecrets(String(cur))
}

export type ProviderErrorContext = 'read' | 'build'

const TYPED_ERROR_NAMES: ReadonlySet<string> = new Set([
  TX_REJECTED,
  REVIEW_EXPIRED,
  EPOCH_REWARD_CHANGED,
  SUBMIT_UNCERTAIN,
])

/** Map auth, rate-limit, stale/broken, and unreachable provider errors to a fresh, secret-redacted Error. */
export function formatBrowserProviderError(
  err: unknown,
  config: ProviderConfig | null,
  network: Network = 'preprod',
  context: ProviderErrorContext = 'read',
): Error {
  if (config?.kind === 'demeter' && hasHttpStatus(err, [401, 403])) {
    return new Error(demeterAuthErrorMessage(network))
  }
  if (
    hasHttpStatus(err, [429]) ||
    (err instanceof Error && (err.message === RATE_LIMIT_MESSAGE || err.message === RATE_LIMIT_BUILD_MESSAGE))
  ) {
    return new Error(context === 'build' ? RATE_LIMIT_BUILD_MESSAGE : RATE_LIMIT_MESSAGE)
  }
  const texts = collectErrorTexts(err)
  if (
    config?.kind === 'yaci' &&
    (hasHttpStatus(err, [500, 502, 503, 504]) ||
      texts.some((t) => PROVIDER_TROUBLE_PATTERNS.some((re) => re.test(t))) ||
      texts.some((t) => UNREACHABLE_PATTERNS.some((re) => re.test(t))))
  ) {
    return new Error(DEVNET_UNREACHABLE_MESSAGE)
  }
  if (texts.some((t) => PROVIDER_TROUBLE_PATTERNS.some((re) => re.test(t)))) {
    return new Error(PROVIDER_TROUBLE_MESSAGE)
  }
  if (texts.some((t) => UNREACHABLE_PATTERNS.some((re) => re.test(t)))) {
    return new Error(
      `Could not reach ${providerLabel(config)} provider. Check your provider settings or try again.`,
    )
  }
  const raw = err instanceof Error ? err.message : (texts[0] ?? String(err))
  // Always construct a fresh Error with no cause so raw provider objects (such as AxiosError with config.baseURL) never escape.
  const out = new Error(redactSecrets(raw))
  if (err instanceof Error && TYPED_ERROR_NAMES.has(err.name)) {
    out.name = err.name
  }
  return out
}

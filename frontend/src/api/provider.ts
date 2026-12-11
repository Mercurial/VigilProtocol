// Browser provider configuration (stored in localStorage only; never logs keys).
import { BlockfrostProvider, KoiosProvider, YaciProvider } from '@meshsdk/core'
import {
  blockfrostPoolSource,
  koiosPoolSource,
  type MetadataLabelSource,
  type PoolSource,
  type VigilProvider,
} from 'vigil-off-chain'
import type { Network } from './types'

export const PROVIDER_STORAGE_KEY = 'vigil.provider.v1'

export type ProviderConfig =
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

export interface EnvLike {
  VITE_INDEXER_URL?: string
  VITE_BLOCKFROST_PROJECT_ID?: string
  VITE_BLOCKFROST_URL?: string
  VITE_KOIOS_URL?: string
  VITE_KOIOS_TOKEN?: string
}

function browserStorage(): StorageLike | undefined {
  return typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : undefined
}

export function loadStoredProvider(storage: StorageLike | undefined = browserStorage()): ProviderConfig | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(PROVIDER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ProviderConfig> | null
    if (!parsed || typeof parsed !== 'object') return null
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
    if (parsed.kind === 'yaci' && typeof parsed.url === 'string' && parsed.url.trim()) {
      return { kind: 'yaci', url: parsed.url.trim() }
    }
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

export function clearStoredProvider(storage: StorageLike | undefined = browserStorage()): void {
  storage?.removeItem(PROVIDER_STORAGE_KEY)
}

export function loadEnvProvider(env: EnvLike = import.meta.env as EnvLike): ProviderConfig | null {
  const indexerUrl = (env.VITE_INDEXER_URL ?? '').trim()
  if (indexerUrl) return { kind: 'yaci', url: indexerUrl }
  const projectId = (env.VITE_BLOCKFROST_PROJECT_ID ?? '').trim()
  if (projectId) return { kind: 'blockfrost', projectId }
  const bfUrl = (env.VITE_BLOCKFROST_URL ?? '').trim()
  if (bfUrl) return { kind: 'blockfrost-url', url: bfUrl }
  const koiosUrl = (env.VITE_KOIOS_URL ?? '').trim()
  const koiosToken = (env.VITE_KOIOS_TOKEN ?? '').trim()
  if (koiosUrl || koiosToken) {
    return { kind: 'koios', url: koiosUrl || undefined, token: koiosToken || undefined }
  }
  return null
}

export function resolveProvider(
  storage: StorageLike | undefined = browserStorage(),
  env?: EnvLike,
): ProviderConfig | null {
  return loadStoredProvider(storage) ?? loadEnvProvider(env)
}

export function providerLabel(config: ProviderConfig | null): string {
  if (!config) return 'Not configured'
  switch (config.kind) {
    case 'blockfrost': return 'Blockfrost'
    case 'blockfrost-url': return 'Blockfrost (URL)'
    case 'koios': return 'Koios'
    case 'yaci': return 'Yaci devnet'
  }
}

const PROVIDER_HTTP_TIMEOUT_MS = 15_000

export const PROVIDER_TROUBLE_MESSAGE =
  'The provider answered with stale or broken data. Nothing was sent. Try again in a few seconds.'

export const FUNDS_CHANGED_MESSAGE =
  "Your wallet's funds changed since you reviewed this transaction. Nothing was sent."

export const EPOCH_REWARD_CHANGED_MESSAGE =
  'Your rewards balance changed while you were reviewing. Nothing was sent.'

export const REVIEW_EXPIRED_MESSAGE =
  'The transaction figures were out of date. Nothing was sent.'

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

function applyAxiosTimeout(provider: VigilProvider, timeoutMs = PROVIDER_HTTP_TIMEOUT_MS): void {
  const defaults = (provider as unknown as { _axiosInstance?: { defaults?: { timeout?: number } } })
    ._axiosInstance?.defaults
  if (defaults) defaults.timeout = timeoutMs
}

export function createChainProvider(
  config: ProviderConfig,
  network: Network,
  origin: string | undefined = browserOrigin(),
): VigilProvider {
  if (config.kind === 'yaci') {
    const provider = new YaciProvider(config.url)
    applyAxiosTimeout(provider)
    return provider
  }
  if (config.kind === 'blockfrost') {
    if (!config.projectId.startsWith(network)) {
      throw new Error(`Blockfrost project id must match network "${network}".`)
    }
    const provider = new BlockfrostProvider(config.projectId)
    applyAxiosTimeout(provider)
    return provider
  }
  if (config.kind === 'blockfrost-url') {
    const provider = new BlockfrostProvider(config.url)
    applyAxiosTimeout(provider)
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
  applyAxiosTimeout(provider)
  return provider
}

export function createBrowserPoolSource(
  config: ProviderConfig,
  network: Network,
  fetchImpl?: typeof fetch,
  origin: string | undefined = browserOrigin(),
): PoolSource | null {
  if (config.kind === 'yaci') return null
  if (config.kind === 'koios') {
    return koiosPoolSource(koiosBaseUrl(config, network, origin), config.token, { network, fetch: fetchImpl })
  }
  if (config.kind === 'blockfrost') {
    return blockfrostPoolSource(`https://cardano-${network}.blockfrost.io/api/v0`, config.projectId, {
      network,
      fetch: fetchImpl,
    })
  }
  return blockfrostPoolSource(config.url, undefined, { network, fetch: fetchImpl })
}

export function createBrowserMetadataSource(
  config: ProviderConfig,
  network: Network,
  origin: string | undefined = browserOrigin(),
): MetadataLabelSource {
  if (config.kind === 'yaci') return { kind: 'yaci', url: config.url }
  if (config.kind === 'koios') {
    return { kind: 'koios', url: koiosBaseUrl(config, network, origin), token: config.token }
  }
  if (config.kind === 'blockfrost') {
    return {
      kind: 'blockfrost',
      url: `https://cardano-${network}.blockfrost.io/api/v0`,
      projectId: config.projectId,
    }
  }
  return { kind: 'blockfrost', url: config.url }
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
        response?: { data?: unknown }
        message?: unknown
        info?: unknown
        data?: unknown
        cause?: unknown
      }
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
  const texts = collectErrorTexts(err)
  if (texts.some((t) => TRANSIENT_BACKEND_PATTERNS.some((re) => re.test(t)))) return false
  if (texts.some((t) => EPOCH_REWARD_PATTERNS.some((re) => re.test(t)))) return true
  return texts.some((t) => LEDGER_REJECTION_PATTERNS.some((re) => re.test(t)))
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
      return cur.message
    }
    if (typeof cur === 'string') {
      const parsed = unwrapJsonObject(cur)
      if (parsed) {
        cur = parsed
        continue
      }
      return cur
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
        return JSON.stringify(cur)
      } catch {
        return String(cur)
      }
    }
    return String(cur)
  }
  return String(cur)
}

/** Map stale/broken/unreachable provider errors to plain user messages (never exposing URLs or keys). */
export function formatBrowserProviderError(err: unknown, config: ProviderConfig | null): Error {
  const texts = collectErrorTexts(err)
  if (texts.some((t) => PROVIDER_TROUBLE_PATTERNS.some((re) => re.test(t)))) {
    return new Error(PROVIDER_TROUBLE_MESSAGE, { cause: err })
  }
  if (texts.some((t) => UNREACHABLE_PATTERNS.some((re) => re.test(t)))) {
    return new Error(`Could not reach ${providerLabel(config)} provider. Check your provider settings or try again.`, {
      cause: err,
    })
  }
  return err instanceof Error ? err : new Error(texts[0] ?? String(err))
}

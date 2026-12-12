import { setTimeout as delay } from 'node:timers/promises'
import type { ProxyOptions } from 'vite'
import { isLoopbackUrl } from './src/api/devnetProxyConfig.ts'

const SCRIPT_ACCOUNT = /^\/yaci-api\/accounts\/(stake_test17[qpzr][023456789acdefghjklmnpqrstuvwxyz]{51})$/
const IDLE_QUERY = "Unexpected error : Current state [Idle] doesn't support this message : MsgQuery(query=DelegationsAndRewardAccountsQuery("

// Yaci labels this unquoted, single-line error application/json. The credential
// bytes, address object IDs and protocol version vary between responses.
function idleScriptQuery(response: Response, bytes: Buffer): boolean {
  if (response.status !== 500 || response.headers.get('content-type')?.split(';')[0] !== 'application/json') return false
  const message = bytes.toString()
  return message.startsWith(IDLE_QUERY) && !/[\r\n]/.test(message) &&
    message.includes('], type=Script)=com.bloxbean.cardano.client.address.Address@')
}

/** Only installed on Vite's existing local Yaci proxy, after host and CORS checks. */
export function yaciAccountBypass(indexer: string, apiPath: string): ProxyOptions['bypass'] {
  if (!isLoopbackUrl(indexer) || !apiPath.startsWith('/')) return
  const base = new URL(indexer)
  if (base.username || base.password || base.search || base.hash) return

  return async (req, res) => {
    const path = req.url ?? ''
    const account = SCRIPT_ACCOUNT.exec(path)?.[1]
    if (!res || req.method !== 'GET' || !account) return
    const h = req.headers
    if (h.authorization || h.cookie || h['proxy-authorization'] || h.project_id) return
    if (h.range || h['content-length'] || h['transfer-encoding'] || h['if-none-match'] || h['if-modified-since']) return

    const target = `${base.origin}${apiPath}/accounts/${account}`
    const disconnected = new AbortController()
    res.once('close', () => disconnected.abort())
    // A single deadline for both reads and the pause, inside the provider's 15 s timeout.
    const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(14_000)])
    const read = async () => {
      const response = await fetch(target, {
        signal, redirect: 'manual', credentials: 'omit', headers: { Accept: 'application/json' },
      })
      return { response, bytes: Buffer.from(await response.arrayBuffer()) }
    }
    try {
      let result = await read()
      if (idleScriptQuery(result.response, result.bytes)) {
        console.warn('[vigil] Local Yaci rejected a script account query in Idle; retrying once.')
        await delay(200, undefined, { signal })
        result = await read()
      }
      res.statusCode = result.response.status
      res.setHeader('Cache-Control', 'no-store')
      for (const name of ['content-type', 'retry-after']) {
        const value = result.response.headers.get(name)
        if (value) res.setHeader(name, value)
      }
      res.end(result.bytes)
    } catch {
      res.statusCode = signal.aborted ? 504 : 502
      res.end()
    }
    // Vite stops on a string bypass result with writableEnded; never proxy a third read.
    return path
  }
}

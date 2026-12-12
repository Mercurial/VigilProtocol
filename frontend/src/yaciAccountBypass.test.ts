import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { yaciAccountBypass } from '../yaciAccountBypass'

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }))

const account = `stake_test17${'q'.repeat(52)}`
const path = `/yaci-api/accounts/${account}`
const base = 'http://127.0.0.1:1234/local'
const bypass = yaciAccountBypass(base, '/local')!
const request = vi.fn<typeof fetch>()
// The real Yaci body is not JSON despite the content type.
const idle = "Unexpected error : Current state [Idle] doesn't support this message : MsgQuery(query=DelegationsAndRewardAccountsQuery(" +
  'era=Conway, stakeAddresses=[com.bloxbean.cardano.client.address.Address@1234], credentialAddressMap={Credential(' +
  `bytes=[${Array(28).fill(0).join(', ')}], type=Script)=com.bloxbean.cardano.client.address.Address@1234}), ` +
  'protocolVersion=AcceptVersion(versionNumber=32791, versionData=N2NVersionData(initiatorOnlyDiffusionMode=false, peerSharing=0, query=false)))'

function upstream(status: number, body: string, type = 'application/json') {
  return new Response(body, { status, headers: { 'content-type': type, 'set-cookie': 'not-forwarded' } })
}

function start(url = path, method = 'GET', headers = {}) {
  const res = Object.assign(new EventEmitter(), { statusCode: 0, setHeader: vi.fn(), end: vi.fn() })
  const done = bypass({ url, method, headers } as IncomingMessage, res as unknown as ServerResponse, {})
  return { done, res }
}

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  request.mockReset()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([200, 500])('retries only once and forwards the actual second response (%i)', async (status) => {
  const body = status === 200 ? '{"active":true}' : idle
  request.mockResolvedValueOnce(upstream(500, idle)).mockResolvedValueOnce(upstream(status, body))
  const { done, res } = start(path, 'GET', { 'x-extra': 'not-forwarded' })
  expect(await done).toBe(path)
  const options = { signal: expect.any(AbortSignal), redirect: 'manual', credentials: 'omit', headers: { Accept: 'application/json' } }
  expect(request.mock.calls).toEqual(Array(2).fill([`${base}/accounts/${account}`, options]))
  expect(delay).toHaveBeenCalledExactlyOnceWith(200, undefined, { signal: request.mock.calls[0]![1]!.signal })
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[vigil] Local Yaci rejected a script account query in Idle; retrying once.')
  expect(res.statusCode).toBe(status)
  expect(res.end).toHaveBeenCalledExactlyOnceWith(Buffer.from(body))
  expect(res.setHeader).not.toHaveBeenCalledWith('set-cookie', expect.anything())
})

it.each([
  [404, idle, 'application/json'], [503, idle, 'application/json'],
  [500, 'unrelated', 'application/json'], [500, JSON.stringify(idle), 'application/json'],
  [500, idle.replace('[Idle]', '[Busy]'), 'application/json'],
  [500, idle.replace('type=Script', 'type=Key'), 'application/json'],
  [500, idle.replace('DelegationsAndRewardAccountsQuery', 'OtherQuery'), 'application/json'],
  [500, idle, 'text/html'],
] as const)('does not retry other upstream responses (%#)', async (status, body, type) => {
  request.mockResolvedValueOnce(upstream(status, body, type))
  const { done, res } = start()
  await done
  expect(request).toHaveBeenCalledTimes(1)
  expect(res.statusCode).toBe(status)
  expect(res.end).toHaveBeenCalledExactlyOnceWith(Buffer.from(body))
  expect(console.warn).not.toHaveBeenCalled()
})

it('leaves unrelated, credentialed and non-GET requests on the ordinary proxy', async () => {
  expect(yaciAccountBypass('https://example.org', '/local')).toBeUndefined()
  for (const call of [start('/yaci-api/tx/submit', 'POST'), start(path, 'POST'), start(path, 'HEAD'),
    start(path.replace('17', '1u')), start(`${path}/rewards`), start(`${path}?page=1`), start(path, 'GET', { cookie: 'test' })]) {
    expect(await call.done).toBeUndefined()
    expect(call.res.end).not.toHaveBeenCalled()
  }
  expect(request).not.toHaveBeenCalled()
})

it.each(['disconnect', 'deadline'])('aborts on %s without retrying', async (cause) => {
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  request.mockRejectedValueOnce(new Error('connection closed'))
  const { done, res } = start()
  if (cause === 'disconnect') res.emit('close')
  else deadline.abort()
  await done
  expect(request.mock.calls[0]![1]!.signal?.aborted).toBe(true)
  expect(request).toHaveBeenCalledTimes(1)
  expect(delay).not.toHaveBeenCalled()
})

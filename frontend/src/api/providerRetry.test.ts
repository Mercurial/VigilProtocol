import { expect, it, vi } from 'vitest'
import { createChainProvider, createRetryFetch, DEVNET_UNREACHABLE_MESSAGE, formatBrowserProviderError } from './provider'

const yaci = { kind: 'yaci' as const, url: 'https://yaci.example.invalid/api/v1' }

// Exercise the actual Mesh response interceptor, without network calls or real sleeps.
function stubProvider(...statuses: number[]) {
  const delays: number[] = []
  const provider = createChainProvider(yaci, 'preprod', undefined, { sleep: async (ms) => { delays.push(ms) } })
  const axios = (provider as unknown as { _axiosInstance: {
    defaults: { adapter?: (config: unknown) => Promise<unknown> }
    post: (url: string) => Promise<unknown>
  } })._axiosInstance
  const adapter = vi.fn(async (config: unknown) => {
    const status = statuses.shift() ?? 504
    if (status === 200) return { config, status, headers: {}, data: { active: true } }
    throw Object.assign(new Error(`HTTP ${status}`), { config, response: { status, headers: {}, data: '' } })
  })
  axios.defaults.adapter = adapter
  return { provider, axios, adapter, delays }
}

it.each([502, 503, 504])('retries a Yaci account GET after HTTP %i', async (status) => {
  const { provider, adapter, delays } = stubProvider(status, 200)
  await expect(provider.get('accounts/stake_test1example')).resolves.toEqual({ active: true })
  expect(adapter).toHaveBeenCalledTimes(2)
  expect(delays).toEqual([1_000])
})

it('still reports a persistent account timeout after three retries', async () => {
  const { provider, adapter, delays } = stubProvider(504, 504, 504, 504)
  const read = provider.get('accounts/stake_test1example').catch((err) => { throw formatBrowserProviderError(err, yaci) })
  await expect(read).rejects.toThrow(DEVNET_UNREACHABLE_MESSAGE)
  expect(adapter).toHaveBeenCalledTimes(4)
  expect(delays).toEqual([1_000, 2_000, 4_000])
})

it.each(['account_info', 'tx/submit'])('never retries a 504 on POST %s', async (path) => {
  const { axios, adapter, delays } = stubProvider(504, 200)
  await expect(axios.post(path)).rejects.toThrow('HTTP 504')
  expect(adapter).toHaveBeenCalledTimes(1)
  expect(delays).toEqual([])
})

it('shares one retry cap across rate limits and gateway errors in fetch', async () => {
  const statuses = [504, 429, 503, 502, 200]
  const request = vi.fn(async () => new Response(null, { status: statuses.shift() }))
  const delays: number[] = []
  const fetch = createRetryFetch(request, { sleep: async (ms) => { delays.push(ms) } })
  const result = await fetch('https://example.invalid/blocks/latest')
  expect(result.status).toBe(502)
  expect(request).toHaveBeenCalledTimes(4)
  expect(delays).toEqual([1_000, 2_000, 4_000])
})

it.each([['POST', 504], ['HEAD', 503], ['GET', 500]] as const)('does not retry fetch %s on %i', async (method, status) => {
  const request = vi.fn(async () => new Response(null, { status }))
  const fetch = createRetryFetch(request, { sleep: async () => {} })
  expect((await fetch('https://example.invalid/account_info', { method })).status).toBe(status)
  expect(request).toHaveBeenCalledTimes(1)
})

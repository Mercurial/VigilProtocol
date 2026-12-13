import { expect, it } from 'vitest'
import { checkServerResponses } from '../e2e/serverResponses'

const url = `http://127.0.0.1:1234/yaci-api/accounts/stake_test17${'q'.repeat(52)}`
const timeout = { url, method: 'GET', status: 504, seenAtStart: 0 }
const success = { ...timeout, status: 200, seenAtStart: 1 }

it('counts each timed-out account GET recovered by a later successful GET', () => {
  expect(checkServerResponses([timeout, success])).toEqual({ serverErrors: [], recovered: 1 })
  expect(checkServerResponses([timeout, timeout, { ...success, seenAtStart: 2 }])).toEqual({ serverErrors: [], recovered: 2 })
})

it('fails an unrecovered 504, including after an earlier recovery', () => {
  expect(checkServerResponses([timeout])).toEqual({ serverErrors: [`504 ${url}`], recovered: 0 })
  expect(checkServerResponses([timeout, success, timeout])).toEqual({ serverErrors: [`504 ${url}`], recovered: 1 })
})

it('requires a new GET to the identical account URL with a successful response', () => {
  for (const change of [{ seenAtStart: 0 }, { method: 'POST' }, { status: 404 }, { url: url.replace(/q$/, 'z') }]) {
    expect(checkServerResponses([timeout, { ...success, ...change }]).serverErrors).toEqual([`504 ${url}`])
  }
})

it('never excuses other server errors, non-GETs or other endpoints after a 200', () => {
  for (const change of [{ status: 500 }, { status: 502 }, { status: 503 }, { method: 'POST' }, { url: `${url}/rewards` }]) {
    const failed = { ...timeout, ...change }
    const later = { ...success, url: failed.url }
    expect(checkServerResponses([failed, later]).serverErrors).toEqual([`${failed.status} ${failed.url}`])
  }
})

it('preserves the existing unregistered wallet key 500 exception for GET only', () => {
  const wallet = { ...timeout, url: url.replace('stake_test17', 'stake_test1u'), status: 500 }
  expect(checkServerResponses([wallet, { ...wallet, method: 'POST' }]).serverErrors).toEqual([`500 ${wallet.url}`])
})

export interface ServerResponse {
  method: string
  url: string
  status: number
  /** Number of responses already recorded when this request started. */
  seenAtStart: number
}

const accountRead = /^https?:\/\/[^/?#]+\/yaci-api\/accounts\/stake_test1[7u][qpzr][023456789acdefghjklmnpqrstuvwxyz]{51}$/

export function checkServerResponses(responses: readonly ServerResponse[]) {
  const serverErrors: string[] = []
  let recovered = 0
  for (const [index, { method, url, status }] of responses.entries()) {
    if (status < 500) continue
    // Yaci Store sometimes returns 500 instead of 404 for an unregistered wallet key during rollback.
    if (method === 'GET' && status === 500 && /\/yaci-api\/accounts\/stake_test1u[a-z0-9]+$/.test(url)) continue

    // An older request still in flight when the timeout arrived is not a retry.
    if (
      method === 'GET' && status === 504 && accountRead.test(url) &&
      responses.some((read) => read.seenAtStart > index && read.method === 'GET' && read.url === url &&
        read.status >= 200 && read.status < 300)
    ) {
      recovered++
      continue
    }
    serverErrors.push(`${status} ${url}`)
  }
  return { serverErrors, recovered }
}

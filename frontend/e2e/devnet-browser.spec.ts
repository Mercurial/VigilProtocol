import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page, type Request } from '@playwright/test'
import { deserializeAddress, serializeRewardAddress } from '@meshsdk/core'
import { decodeVigilMetadata, fetchVigilMetadataEntries } from 'vigil-off-chain'
import { checkServerResponses, type ServerResponse } from './serverResponses'

const INDEXER_URL = (process.env.VIGIL_INDEXER_URL || 'http://127.0.0.1:8080/api/v1').replace(/\/+$/, '')
const SERVICE_URL = (process.env.VIGIL_DEVNET_SERVICE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '')
const SHOTS_DIR = path.resolve(import.meta.dirname, '..', 'test-results', 'shots')

interface DevnetPoolInfo {
  id: string
  ticker: string
  name: string
  producing: boolean
}

interface DevnetConfig {
  network: string
  epochLengthSec: number
  settingsPolicy: string
  deployment: {
    treasury: string
    feeBps: number
  }
  pools: DevnetPoolInfo[]
}

interface IndexerAccount {
  stake_address: string
  active: boolean
  pool_id: string | null
  controlled_amount: string
  withdrawable_amount: string
}

interface IndexerTx {
  hash: string
  fees: string
  block_height: number
  slot: number
}

interface IndexerTxUtxos {
  hash: string
  inputs: Array<{ address: string; amount: Array<{ unit: string; quantity: string }> }>
  outputs: Array<{
    address: string
    amount: Array<{ unit: string; quantity: string }>
    inline_datum?: string | null
  }>
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}: ${await res.text().catch(() => '')}`)
  return (await res.json()) as T
}

async function fetchAccount(stakeAddress: string): Promise<IndexerAccount | null> {
  const res = await fetch(`${INDEXER_URL}/accounts/${stakeAddress}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status} reading account ${stakeAddress}`)
  const raw = (await res.json()) as Partial<IndexerAccount>
  return {
    stake_address: raw.stake_address ?? stakeAddress,
    active: typeof raw.active === 'boolean' ? raw.active : Boolean(raw.pool_id),
    pool_id: raw.pool_id ?? null,
    controlled_amount: String(raw.controlled_amount ?? '0'),
    withdrawable_amount: String(raw.withdrawable_amount ?? '0'),
  }
}

// Only the one-shot reads use this; reward and rebalance reads already poll.
async function fetchAccountWithTimeoutRetry(stakeAddress: string, stage: string): Promise<IndexerAccount | null> {
  try {
    return await fetchAccount(stakeAddress)
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'TimeoutError') throw error
    console.warn(`[devnet browser] ${stage}: indexer account GET timed out; retrying once`)
    return fetchAccount(stakeAddress)
  }
}

async function fetchAddressLovelace(address: string): Promise<bigint> {
  const res = await fetch(`${INDEXER_URL}/addresses/${address}/utxos`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 404) return 0n
  if (!res.ok) throw new Error(`HTTP ${res.status} reading UTxOs for ${address}`)
  const utxos = (await res.json()) as Array<{ amount: Array<{ unit: string; quantity: string }> }>
  return utxos.reduce((sum, u) => {
    const coin = u.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0'
    return sum + BigInt(coin)
  }, 0n)
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
  intervalMs = 2_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastErr: unknown
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? ` (last error: ${String(lastErr)})` : ''}`,
  )
}

/** Parse exact lovelace from a `<span class="ada">` string like `−0.168141 ADA` or `5,000.000000 ADA`. */
function parseAdaText(text: string): bigint {
  const cleaned = text.replace(/[−\-+,\s]|ADA/g, '')
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(cleaned)
  if (!match) throw new Error(`Could not parse ADA amount from "${text}"`)
  const whole = BigInt(match[1]!)
  const frac = BigInt((match[2] ?? '').padEnd(6, '0'))
  return whole * 1_000_000n + frac
}

/** Read all label -> lovelace rows from the open dialog's `.receipt`. */
async function readReceipt(page: Page): Promise<Map<string, bigint>> {
  const rows = await page.locator('.dialog .receipt .receipt-row').evaluateAll((els) =>
    els.map((el) => ({
      label: el.querySelector('dt')?.textContent?.trim() ?? '',
      value: el.querySelector('dd')?.textContent?.trim() ?? '',
    })),
  )
  const map = new Map<string, bigint>()
  for (const r of rows) {
    if (r.label && r.value && /\d/.test(r.value)) {
      map.set(r.label, parseAdaText(r.value))
    }
  }
  return map
}

function receiptValue(receipt: Map<string, bigint>, pattern: RegExp): bigint {
  for (const [k, v] of receipt.entries()) {
    if (pattern.test(k)) return v
  }
  throw new Error(`Receipt row matching ${pattern} not found in: ${[...receipt.keys()].join(', ')}`)
}

/** Wait until we are safely inside the middle of an epoch (past slot 3 and at least `minRemainingSec` before the boundary). */
async function waitAwayFromEpochBoundary(epochLengthSec: number, minRemainingSec = 12): Promise<void> {
  const deadline = Date.now() + (epochLengthSec + 15) * 1_000
  while (Date.now() < deadline) {
    const blk = await fetchJson<{ epoch_slot: number }>(`${INDEXER_URL}/blocks/latest`)
    const slotInEpoch = blk.epoch_slot % epochLengthSec
    const remaining = epochLengthSec - slotInEpoch
    if (slotInEpoch >= 3 && remaining >= minRemainingSec) return
    await new Promise((r) => setTimeout(r, 1_500))
  }
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  // Let CSS entrance transitions (lhero-in / page-in / dialog-in) settle before snapping.
  await page.waitForTimeout(650)
  await page.screenshot({ path: path.join(SHOTS_DIR, name), fullPage: false })
}

/** Track submitted tx hashes from Vite's `/yaci-api/tx/submit` proxy responses and assert zero page/server errors. */
function attachMonitors(page: Page) {
  const submittedHashes: string[] = []
  const pageErrors: string[] = []
  const responses: ServerResponse[] = []
  const seenAtStart = new WeakMap<Request, number>()

  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('request', (req) => seenAtStart.set(req, responses.length))
  page.on('response', async (res) => {
    const url = res.url()
    if (res.status() >= 500 || url.includes('/yaci-api/accounts/')) {
      const req = res.request()
      responses.push({ method: req.method(), url, status: res.status(), seenAtStart: seenAtStart.get(req) ?? 0 })
    }
    if (url.includes('/yaci-api/tx/submit') && res.ok()) {
      const raw = (await res.text().catch(() => '')).trim().replace(/^"|"$/g, '')
      if (/^[0-9a-f]{64}$/i.test(raw)) submittedHashes.push(raw.toLowerCase())
    }
  })

  return {
    submittedHashes,
    assertHealthy() {
      const { serverErrors, recovered } = checkServerResponses(responses)
      console.log(`[devnet browser] Recovered account GET timeouts (504): ${recovered}`)
      expect(pageErrors, `Unexpected page errors: ${pageErrors.join('; ')}`).toEqual([])
      expect(serverErrors, `Unexpected 5xx responses: ${serverErrors.join('; ')}`).toEqual([])
    },
  }
}

/** Confirm the currently open transaction dialog, retrying once if an epoch boundary refreshed a withdrawal. */
async function confirmDialogAndGetTxHash(
  page: Page,
  submittedHashes: string[],
  expectedDoneTitle: string,
  outcomeTimeout = 120_000,
): Promise<{ txHash: string; receipt: Map<string, bigint> }> {
  const primary = page.locator('.dialog-foot button.btn-primary')
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(primary).toBeEnabled({ timeout: 30_000 })
    const receipt = await readReceipt(page)
    const prevCount = submittedHashes.length
    await primary.click()

    const doneHeading = page.locator('.dialog h3', { hasText: expectedDoneTitle })
    const refreshedNotice = page.locator('.dialog .notice', { hasText: /The figures were out of date|Your rewards changed/i })

    const outcome = await Promise.race([
      doneHeading.waitFor({ state: 'visible', timeout: outcomeTimeout }).then(() => 'confirmed' as const),
      refreshedNotice.waitFor({ state: 'visible', timeout: outcomeTimeout }).then(() => 'refreshed' as const),
    ])

    if (outcome === 'confirmed') {
      const txHash = await waitFor(
        `submitted tx hash for ${expectedDoneTitle}`,
        async () => (submittedHashes.length > prevCount ? submittedHashes[submittedHashes.length - 1] : null),
        10_000,
        200,
      )
      return { txHash, receipt }
    }
    // Dialog noticed an epoch boundary reward change and is rebuilding — wait for rebuild and confirm the updated receipt.
  }
  throw new Error(`Dialog "${expectedDoneTitle}" did not confirm after retry`)
}

/** Read the full account base address from `/app/account` and derive its script reward address. */
async function readAccountAddresses(
  page: Page,
): Promise<{ accountAddress: string; stakeAddress: string; stakeHash: string }> {
  await page.locator('.sidenav a', { hasText: 'Account' }).click()
  const addrEl = page.locator('.anatomy-addr').first()
  await expect(addrEl).toBeVisible({ timeout: 20_000 })
  const accountAddress = (await addrEl.textContent())?.replace(/\s+/g, '') ?? ''
  expect(accountAddress).toMatch(/^addr_test1[a-z0-9]{90,}$/)
  const parts = deserializeAddress(accountAddress)
  const stakeHash = (parts.stakeScriptCredentialHash || parts.stakeCredentialHash).toLowerCase()
  expect(stakeHash).toMatch(/^[0-9a-f]{56}$/)
  const stakeAddress = serializeRewardAddress(stakeHash, true, 0)
  return { accountAddress, stakeAddress, stakeHash }
}

function sumLovelace(items: Array<{ amount: Array<{ unit: string; quantity: string }> }>): bigint {
  return items.reduce(
    (s, item) => s + BigInt(item.amount.find((a) => a.unit === 'lovelace')?.quantity ?? '0'),
    0n,
  )
}

type IncidentKind = 'healthy' | 'saturated' | 'retiring' | 'stopped'

const PANEL_INCIDENT: Record<IncidentKind, { button: string; result: string }> = {
  healthy: { button: 'Reset', result: 'reset' },
  saturated: { button: 'Saturate', result: 'saturated' },
  retiring: { button: 'Retire', result: 'retiring' },
  stopped: { button: 'Stop blocks', result: 'shows no blocks' },
}

/** Trigger a simulated devnet incident on a producing pool via the UI controls. */
async function triggerIncident(page: Page, ticker: string, kind: IncidentKind): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Devnet tools', exact: true })
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const panel = page.getByRole('region', { name: 'Devnet tools' })
  const pool = panel.getByRole('radiogroup', { name: 'Pool' }).getByRole('radio', { name: ticker, exact: true })
  await pool.check()
  const { button, result } = PANEL_INCIDENT[kind]
  const action = panel.getByRole('button', { name: button, exact: true })
  await expect(action).toBeEnabled({ timeout: 15_000 })
  await action.click()
  await expect(panel.getByRole('status')).toHaveText(`${ticker} ${result}.`, { timeout: 15_000 })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
}

test.describe.serial('Vigil local devnet browser end-to-end', () => {
  let config: DevnetConfig
  let northId: string
  let tideId: string

  test.beforeAll(async () => {
    config = await fetchJson<DevnetConfig>(`${SERVICE_URL}/config`)
    expect(config.pools.length).toBe(32)
    expect(config.deployment.feeBps).toBe(500)
    expect(config.deployment.treasury).toMatch(/^addr_test1/)
    northId = config.pools.find((p) => p.ticker === 'NORTH')!.id
    tideId = config.pools.find((p) => p.ticker === 'TIDE')!.id
    expect(northId).toMatch(/^pool1/)
    expect(tideId).toMatch(/^pool1/)
  })

  test('full lifecycle: connect, open on NORTH, deposit 5,000 ADA, real rewards without incident, withdraw with exact 5% fee, close, reclaim', async ({
    page,
  }) => {
    const mon = attachMonitors(page)

    // 1. Landing page shows devnet network label
    await page.goto('/')
    await expect(page.locator('h1')).toBeVisible()
    await expect(page.locator('body')).toContainText('Cardano devnet')
    await shot(page, '01-landing.png')

    await page.getByRole('link', { name: 'Launch app' }).first().click()
    await expect(page).toHaveURL(/\/app/)

    // 2. Connect built-in Devnet wallet (auto-funded with 10,000 test ADA)
    await page.getByRole('button', { name: 'Connect wallet' }).first().click()
    const devnetWalletBtn = page.getByRole('button', { name: /Devnet wallet \(test keys, this machine only\)/ })
    await expect(devnetWalletBtn).toBeVisible()
    await shot(page, '02-connect-dialog.png')
    await devnetWalletBtn.click()

    await expect(page.locator('.walletbtn-bal')).toContainText('10,000', { timeout: 60_000 })
    await expect(page.locator('body')).toContainText('Open a Vigil account', { timeout: 30_000 })
    await expect(page.locator('.startnote')).toContainText('Your account would start in NORTH')
    await expect(page.getByRole('button', { name: 'Choose a pool group', exact: true })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('button', { name: 'Devnet tools', exact: true })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.netbadge')).toHaveText('Devnet')
    await expect(page.getByRole('progressbar', { name: /Epoch \d+/ })).toBeVisible()
    await shot(page, '03-no-account.png')

    // 3. Open account in core (starts directly on NORTH, the best producing pool)
    await page.getByRole('button', { name: 'Open account' }).click()
    await expect(page.locator('.dialog .kv > div', { has: page.getByText('Starts in', { exact: true }) })).toContainText('NORTH', { timeout: 30_000 })
    await expect(page.locator('.dialog .kv > div', { has: page.getByText('Pools', { exact: true }) }).locator('dd')).toHaveText('Automatic')
    await expect(page.locator('.dialog-foot button.btn-primary')).toBeEnabled({ timeout: 30_000 })
    await shot(page, '04-open-review.png')
    const openRes = await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'Your Vigil account is open')

    const openTx = await fetchJson<IndexerTx>(`${INDEXER_URL}/txs/${openRes.txHash}`)
    expect(BigInt(openTx.fees)).toBe(receiptValue(openRes.receipt, /Network fee/i))

    // Proceed straight to Deposit 5,000 ADA from the Open Confirmed dialog
    await page.getByRole('button', { name: 'Deposit ADA' }).click()
    await page.locator('input#amount').fill('5000')
    await expect(page.locator('.dialog-foot button.btn-primary')).toBeEnabled({ timeout: 30_000 })
    await shot(page, '05-deposit-review.png')
    const depRes = await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'Deposit confirmed')
    const depositedAt = Date.now()
    await page.getByRole('button', { name: 'Done' }).click()

    // Read full account & stake addresses from Account page, then verify open (on NORTH) + deposit on chain
    const { accountAddress, stakeAddress } = await readAccountAddresses(page)
    const depTx = await fetchJson<IndexerTx>(`${INDEXER_URL}/txs/${depRes.txHash}`)
    const depUtxos = await fetchJson<IndexerTxUtxos>(`${INDEXER_URL}/txs/${depRes.txHash}/utxos`)
    expect(BigInt(depTx.fees)).toBe(receiptValue(depRes.receipt, /Network fee/i))
    const ownerWalletAddress = depUtxos.inputs.find((i) => i.address !== accountAddress)?.address ?? ''
    expect(ownerWalletAddress).toMatch(/^addr_test1/)
    const depositedOutput = sumLovelace(depUtxos.outputs.filter((o) => o.address === accountAddress))
    expect(depositedOutput).toBe(5_000_000_000n)
    expect(await fetchAddressLovelace(accountAddress)).toBe(5_000_000_000n)

    const accAfterOpen = await fetchAccountWithTimeoutRetry(stakeAddress, 'initial NORTH delegation')
    expect(accAfterOpen?.active).toBe(true)
    expect(accAfterOpen?.pool_id).toBe(northId)

    // 4. Overview with 5,000 ADA staked on NORTH
    await page.locator('.sidenav a', { hasText: 'Overview' }).click()
    await expect(page.locator('.stat-ticker')).toHaveText('NORTH')
    await shot(page, '06-overview-north.png')

    // 5. Pools page: 16 core pools, 4 producing pools first, KELP marked not producing with dash return and no Simulate controls
    await page.locator('.sidenav a', { hasText: 'Pools' }).click()
    await expect(page.locator('tbody tr')).toHaveCount(16)
    await expect(page.locator('.tablenote .simtag')).toHaveText('Simulated')
    await expect(page.locator('.pools tbody tr[data-producing="true"]')).toHaveCount(4)
    const firstFourTickers = await page.locator('tbody tr .pool-ticker').evaluateAll((els) =>
      els.slice(0, 4).map((el) => el.textContent?.trim() ?? ''),
    )
    expect(firstFourTickers).toEqual(['NORTH', 'TIDE', 'REEF', 'GULL'])
    const kelpRow = page.locator('tbody tr', { hasText: 'KELP' })
    await expect(kelpRow).toContainText('No blocks')
    await expect(kelpRow.locator('.col-status .sr-only')).toHaveText('2 of last 2 epochs without blocks')
    await expect(kelpRow.locator('.col-return')).toHaveText('–')
    await expect(kelpRow.locator('.col-return')).not.toContainText('%')
    await expect(kelpRow.getByRole('tablist')).toHaveCount(0)
    await shot(page, '07-pools.png')

    // 6. Wait for real rewards from NORTH without triggering any incident (>= 25 ADA so 5% fee clears the ~1.15 ADA floor)
    const rewarded = await waitFor(
      'real rewards from NORTH (>= 25 ADA)',
      async () => {
        const a = await fetchAccount(stakeAddress)
        if (!a) return null
        return BigInt(a.withdrawable_amount) >= 25_000_000n ? a : null
      },
      330_000,
      3_000,
    )
    const northRewardSec = ((Date.now() - depositedAt) / 1_000).toFixed(1)
    console.log(
      `[timing] NORTH deposit to first reward (>=25 ADA): ${northRewardSec}s ` +
        `(${(Number(rewarded.withdrawable_amount) / 1e6).toFixed(6)} ADA)`,
    )
    expect(rewarded.pool_id).toBe(northId)
    expect(BigInt(rewarded.withdrawable_amount)).toBeGreaterThanOrEqual(25_000_000n)

    // 7. Visit Rewards page and withdraw away from an epoch boundary so exact rewards stay stable during review -> submit
    await page.locator('.sidenav a', { hasText: 'Rewards' }).click()
    const withdrawBtn = page.getByRole('button', { name: 'Withdraw rewards' }).first()
    await expect(withdrawBtn).toBeEnabled({ timeout: 25_000 })
    await expect(page.locator('body')).toContainText('Vigil fee (5%)')
    await expect(page.locator('body')).toContainText(/NORTH|No per-epoch history yet\./)
    await shot(page, '08-rewards-north.png')

    await waitAwayFromEpochBoundary(config.epochLengthSec, 12)
    await withdrawBtn.click()
    await expect(page.locator('.dialog-foot button.btn-primary')).toBeEnabled({ timeout: 30_000 })
    await shot(page, '09-withdraw-review.png')
    // Allow for the app's 180s confirmation window and 15s post-confirmation refresh.
    const wdRes = await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'Rewards withdrawn', 240_000)
    await page.getByRole('button', { name: 'Done' }).click()

    // Verify exact 5% treasury fee and network fee against the on-chain withdrawal transaction itself.
    const wdTx = await fetchJson<IndexerTx>(`${INDEXER_URL}/txs/${wdRes.txHash}`)
    const wdUtxos = await fetchJson<IndexerTxUtxos>(`${INDEXER_URL}/txs/${wdRes.txHash}/utxos`)
    // A Vigil withdraw tx has no deposits/refunds/minting, so ledger value conservation gives
    // the exact on-chain withdrawn reward amount: sum(outputs) + fee - sum(inputs).
    const onChainWithdrawn = sumLovelace(wdUtxos.outputs) + BigInt(wdTx.fees) - sumLovelace(wdUtxos.inputs)
    expect(onChainWithdrawn).toBeGreaterThanOrEqual(25_000_000n)
    const wdListRes = await fetch(`${INDEXER_URL}/txs/${wdRes.txHash}/withdrawals`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (wdListRes.ok) {
      const wdList = (await wdListRes.json()) as Array<{ address: string; amount: string }>
      const entry = wdList.find((w) => w.address === stakeAddress)
      expect(entry).toBeDefined()
      expect(BigInt(entry!.amount)).toBe(onChainWithdrawn)
    }
    const expectedOnChain5PctFee = (onChainWithdrawn * BigInt(config.deployment.feeBps) + 9_999n) / 10_000n
    const reviewedRewards = receiptValue(wdRes.receipt, /Rewards withdrawn/i)
    const reviewedVigilFee = receiptValue(wdRes.receipt, /Vigil fee \(5%\)/i)
    const reviewedWdNetFee = receiptValue(wdRes.receipt, /Network fee/i)
    expect(reviewedRewards).toBe(onChainWithdrawn)
    expect(reviewedVigilFee).toBe(expectedOnChain5PctFee)
    expect(BigInt(wdTx.fees)).toBe(reviewedWdNetFee)

    const treasuryOutputs = wdUtxos.outputs.filter((o) => o.address === config.deployment.treasury)
    expect(treasuryOutputs.length).toBeGreaterThanOrEqual(1)
    const treasuryPaid = sumLovelace(treasuryOutputs)
    expect(treasuryPaid).toBe(expectedOnChain5PctFee)
    expect(treasuryOutputs.some((o) => Boolean(o.inline_datum))).toBe(true)

    // 8. Account page -> Close account
    await page.locator('.sidenav a', { hasText: 'Account' }).click()
    await expect(page.locator('.anatomy-addr')).toBeVisible()
    await shot(page, '10-account.png')

    await waitAwayFromEpochBoundary(config.epochLengthSec, 12)
    await page.getByRole('button', { name: 'Close account' }).click()
    const closeRes = await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'Your account is closed')

    const closeTx = await fetchJson<IndexerTx>(`${INDEXER_URL}/txs/${closeRes.txHash}`)
    expect(BigInt(closeTx.fees)).toBe(receiptValue(closeRes.receipt, /Network fee/i))
    const accAfterClose = await fetchAccountWithTimeoutRetry(stakeAddress, 'account after close')
    expect(accAfterClose === null || accAfterClose.active === false).toBe(true)

    // 9. Move all 5,000 ADA back to wallet from Close Confirmed dialog
    const accountBeforeReclaim = await fetchAddressLovelace(accountAddress)
    const walletBeforeReclaim = await fetchAddressLovelace(ownerWalletAddress)
    expect(accountBeforeReclaim).toBe(5_000_000_000n)

    await page.getByRole('button', { name: /^Withdraw .* ADA$/ }).click()
    await expect(page.locator('.dialog-foot button.btn-primary')).toBeEnabled({ timeout: 30_000 })
    await shot(page, '11-reclaim-review.png')
    const recRes = await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'ADA withdrawn')
    await page.getByRole('button', { name: 'Done' }).click()

    const recTx = await fetchJson<IndexerTx>(`${INDEXER_URL}/txs/${recRes.txHash}`)
    expect(BigInt(recTx.fees)).toBe(receiptValue(recRes.receipt, /Network fee/i))
    expect(await fetchAddressLovelace(accountAddress)).toBe(0n)
    const walletAfterReclaim = await fetchAddressLovelace(ownerWalletAddress)
    expect(walletAfterReclaim - walletBeforeReclaim).toBe(accountBeforeReclaim - BigInt(recTx.fees))
    await expect(page.locator('body')).toContainText('No Vigil account yet', { timeout: 25_000 })
    await shot(page, '12-after-close-reclaim.png')

    mon.assertHealthy()
  })

  test('incident recovery: stopping NORTH moves account to TIDE and earns real rewards from TIDE', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    const mon = attachMonitors(page)

    try {
      await page.goto('/app')
      await page.getByRole('button', { name: 'Connect wallet' }).first().click()
      await page.getByRole('button', { name: /Devnet wallet \(test keys, this machine only\)/ }).click()
      await expect(page.locator('.walletbtn-bal')).toContainText('10,000', { timeout: 60_000 })
      await expect(page.locator('.startnote')).toContainText('Your account would start in NORTH', { timeout: 30_000 })

      // Open account on NORTH and deposit 5,000 ADA
      await page.getByRole('button', { name: 'Open account' }).click()
      await expect(page.locator('.dialog .kv > div', { has: page.getByText('Starts in', { exact: true }) })).toContainText('NORTH', { timeout: 30_000 })
      await expect(page.locator('.dialog .kv > div', { has: page.getByText('Pools', { exact: true }) }).locator('dd')).toHaveText('Automatic')
      await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'Your Vigil account is open')

      await page.getByRole('button', { name: 'Deposit ADA' }).click()
      await page.locator('input#amount').fill('5000')
      await confirmDialogAndGetTxHash(page, mon.submittedHashes, 'Deposit confirmed')
      await page.getByRole('button', { name: 'Done' }).click()

      const { stakeAddress, stakeHash: tideStakeHash } = await readAccountAddresses(page)
      const accOnNorth = await fetchAccountWithTimeoutRetry(stakeAddress, 'incident scenario initial NORTH delegation')
      expect(accOnNorth?.pool_id).toBe(northId)

      // Stop NORTH via the single incident helper -> operator moves account to TIDE
      await page.locator('.sidenav a', { hasText: 'Overview' }).click()
      await expect(page.locator('.stat-ticker')).toHaveText('NORTH')
      await triggerIncident(page, 'NORTH', 'stopped')

      await waitFor(
        'operator rebalance NORTH -> TIDE on chain',
        async () => {
          const a = await fetchAccount(stakeAddress)
          return a?.pool_id === tideId ? a : null
        },
        75_000,
        2_000,
      )
      const tideMovedAt = Date.now()
      await expect(page.locator('.stat-ticker')).toHaveText('TIDE', { timeout: 25_000 })
      await expect(page.locator('body')).toContainText('NORTH')
      await shot(page, '13-overview-after-move.png')

      // Activity records the NORTH -> TIDE no_blocks move
      await page.locator('.sidenav a', { hasText: 'Activity' }).click()
      await expect(page.locator('.activity li').first()).toContainText('NORTH')
      await expect(page.locator('.activity li').first()).toContainText('TIDE')
      await expect(page.locator('.activity li').first()).toContainText(/no blocks/i)
      await shot(page, '14-activity-north-to-tide.png')

      const tideDeadline = tideMovedAt + 330_000
      const remainingMs = () => Math.max(1_000, tideDeadline - Date.now())

      // Read the exact chain epoch in which the NORTH -> TIDE rebalance landed and assert label 84445 metadata.
      const tideMoveRecord = await waitFor(
        'NORTH -> TIDE rebalance metadata on chain',
        async () => {
          const entries = await fetchVigilMetadataEntries({ kind: 'yaci', url: INDEXER_URL })
          for (const m of entries) {
            try {
              const dec = decodeVigilMetadata(m.metadata)
              if (
                dec.type === 'rebalance' &&
                dec.accountHash === tideStakeHash &&
                dec.fromPool === northId &&
                dec.toPool === tideId
              ) {
                return { txHash: m.txHash, dec }
              }
            } catch {
              // ignore unrelated or malformed label entries
            }
          }
          return null
        },
        30_000,
        1_000,
      )
      expect(tideMoveRecord.dec.type === 'rebalance' && tideMoveRecord.dec.reason.code).toBe('no_blocks')
      const tideMoveTx = await fetchJson<IndexerTx>(`${INDEXER_URL}/txs/${tideMoveRecord.txHash}`)
      const tideMoveBlock = await fetchJson<{ epoch: number }>(`${INDEXER_URL}/blocks/${tideMoveTx.block_height}`)
      const moveEpoch = tideMoveBlock.epoch

      // Any snapshot taken while still on NORTH (epoch <= moveEpoch - 1) pays out by the
      // start of epoch moveEpoch + 3. TIDE's first snapshot (taken at end of moveEpoch) is
      // active in moveEpoch + 2 and pays at the start of moveEpoch + 4. Capture the balance
      // during moveEpoch + 3 (after any NORTH payout has indexed) so we prove rewards grew
      // specifically once TIDE's payout landed at epoch >= moveEpoch + 4.
      const preTideState = await waitFor(
        `epoch ${moveEpoch + 3} baseline before TIDE payout`,
        async () => {
          const blk = await fetchJson<{ epoch: number; epoch_slot: number }>(`${INDEXER_URL}/blocks/latest`)
          const slotInEpoch = blk.epoch_slot % config.epochLengthSec
          if (blk.epoch < moveEpoch + 3) return null
          if (blk.epoch === moveEpoch + 3 && slotInEpoch < 15) return null
          const a = await fetchAccount(stakeAddress)
          return a ? { epoch: blk.epoch, account: a } : null
        },
        remainingMs(),
        2_000,
      )
      expect(preTideState.epoch).toBe(moveEpoch + 3)
      expect(preTideState.account.pool_id).toBe(tideId)
      const rewardsBeforeTide = BigInt(preTideState.account.withdrawable_amount)

      // Verify real rewards arrive from TIDE (strictly above the pre-TIDE baseline at >= moveEpoch + 4)
      const tideRewarded = await waitFor(
        `real rewards from TIDE (epoch >= ${moveEpoch + 4}, > ${rewardsBeforeTide})`,
        async () => {
          const blk = await fetchJson<{ epoch: number }>(`${INDEXER_URL}/blocks/latest`)
          if (blk.epoch < moveEpoch + 4) return null
          const a = await fetchAccount(stakeAddress)
          if (!a) return null
          return BigInt(a.withdrawable_amount) > rewardsBeforeTide ? { epoch: blk.epoch, account: a } : null
        },
        remainingMs(),
        3_000,
      )
      const tideDelta = BigInt(tideRewarded.account.withdrawable_amount) - rewardsBeforeTide
      const tideRewardSec = ((Date.now() - tideMovedAt) / 1_000).toFixed(1)
      console.log(
        `[timing] NORTH -> TIDE move (epoch ${moveEpoch}) to TIDE reward (epoch ${tideRewarded.epoch}): ` +
          `${tideRewardSec}s (+${(Number(tideDelta) / 1e6).toFixed(6)} ADA; baseline ${(Number(rewardsBeforeTide) / 1e6).toFixed(6)} ADA)`,
      )
      expect(tideRewarded.epoch).toBeGreaterThanOrEqual(moveEpoch + 4)
      expect(tideRewarded.account.pool_id).toBe(tideId)
      expect(tideDelta).toBeGreaterThan(0n)

      // Capture Overview showing TIDE, rewards available, and the NORTH -> TIDE move under Recent activity (no toast)
      await page.locator('.sidenav a', { hasText: 'Overview' }).click()
      await expect(page.locator('.stat-ticker')).toHaveText('TIDE')
      await expect(page.getByRole('button', { name: 'Withdraw rewards' }).first()).toBeEnabled({ timeout: 30_000 })
      await expect(page.locator('.activity li').first()).toContainText('NORTH')
      await expect(page.locator('.activity li').first()).toContainText('TIDE')
      await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 8_000 }).catch(() => {})
      await shot(page, '15-overview-after-move-rewards.png')

      mon.assertHealthy()
    } finally {
      await context.close()
    }
  })
})

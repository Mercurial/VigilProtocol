import fs from 'node:fs'
import { chromium, defineConfig } from '@playwright/test'

function resolveExecutablePath(): string | undefined {
  const override = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim()
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH does not exist: ${override}`)
    }
    return override
  }
  const bundled = chromium.executablePath()
  if (bundled && fs.existsSync(bundled)) return undefined
  throw new Error(
    'No Chromium binary found for Playwright. Run `cd frontend && npx playwright install --with-deps chromium` or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.',
  )
}

const executablePath = resolveExecutablePath()

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  expect: {
    timeout: 20_000,
  },
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    baseURL: process.env.VIGIL_E2E_URL || 'http://127.0.0.1:5188',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: executablePath ? { executablePath } : undefined,
  },
})

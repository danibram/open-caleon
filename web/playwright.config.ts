import { defineConfig } from '@playwright/test'
const port = Number(process.env.CALEON_TEST_PORT || 4179)
const baseURL = `http://127.0.0.1:${port}`
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: `pnpm preview --host 127.0.0.1 --port ${port} --strictPort`,
    env: { VITE_MOCK: '1', CALEON_WEATHER_API: '' },
    url: baseURL,
  },
})

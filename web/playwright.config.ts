import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:4179',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: 'pnpm preview --host 127.0.0.1 --port 4179 --strictPort',
    env: { VITE_MOCK: '1', CALEON_WEATHER_API: '' },
    url: 'http://127.0.0.1:4179',
  },
})

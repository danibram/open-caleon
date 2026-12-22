import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createServer, type ViteDevServer } from 'vite'

let dev: ViteDevServer
test.beforeAll(async () => {
  dev = await createServer({
    root: process.cwd(),
    server: { host: '127.0.0.1', port: 0, proxy: { '/api': 'http://127.0.0.1:1' } },
    logLevel: 'error',
  })
  await dev.listen()
})
test.afterAll(async () => {
  await dev.close()
})
async function scenario(page: Page, old: number, kind: string) {
  const state = JSON.parse(readFileSync('src/mocks/state.json', 'utf8'))
  state.updated = Math.floor(Date.now() / 1000)
  state.read_only = false
  state.mode_temps = { 0: { regular: 21 } }
  const week = (start: number) =>
    Array.from({ length: 7 }, () =>
      Array.from({ length: 48 }, (_, i) => (i >= start && i < 34 ? 'regular' : 'off')),
    )
  const original = week(old)
  state.rooms[0].week = original
  const timer = { days: original, modes: ['regular', 'off'] }
  const writes: string[] = []
  const decision = {
    kind,
    before: { start: old, end: 34 },
    start: 15,
    end: 34,
    target: 21,
    expected: 9,
    count: 10,
    active: 100,
    beforeActive: 120,
    beforeHits: 9,
    draft: week(15),
  }
  await page.route('**/src/efficiency/optimizer.ts*', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: 'export function optimize(){return ' + JSON.stringify(decision) + '}',
    }),
  )
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const request = route.request()
      if (request.method() !== 'GET') writes.push(request.url())
      const path = new URL(request.url()).pathname
      const data: Record<string, unknown> = {
        '/api/state': state,
        '/api/weather': { settings: { enabled: false }, status: {} },
        '/api/weather/history': [],
        '/api/rooms/0/timer': timer,
      }
      return route.fulfill({ json: data[path] ?? {} })
    },
  )
  await page.addInitScript(
    (device) =>
      localStorage.setItem(
        'caleon.usage.1.' + device + '.0',
        JSON.stringify({
          days: [0, 1, 2, 3, 4, 5, 6],
          enter: 18,
          leave: 34,
          mode: 'regular',
          advance: 6,
        }),
      ),
    state.device,
  )
  await page.goto(dev.resolvedUrls!.local[0] + '#/charts?view=calefaccion&room=0')
  return { writes, timer, week }
}
for (const [kind, old, copy] of [
  ['change', 14, 'Retrasa'],
  ['change', 16, 'Adelanta'],
  ['keep', 15, 'Mantén'],
  ['missing', 15, 'Faltan'],
] as const) {
  test(
    'CAL-33 ' + copy + ' shows one decision at both widths without writing',
    async ({ page }) => {
      const { writes } = await scenario(page, old, kind)
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 812 })
        await expect(page.locator('.usage-result')).toContainText(copy)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      }
      const action = page.getByRole('button', { name: 'Revisar el cambio' })
      await expect(action).toHaveCount(kind === 'change' ? 1 : 0)
      if (kind === 'change') {
        await action.focus()
        await page.keyboard.press('Enter')
        await expect(page.locator('.simulation summary')).toContainText('3 h 30 min')
        await page.getByRole('button', { name: 'Descartar', exact: true }).click()
        await expect(page.locator('.simulation summary')).toContainText('0 min con cambios')
      }
      expect(writes).toEqual([])
    },
  )
}
test.describe('CAL-33 mobile', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } })
  test('rejects a stale week before saving', async ({ page }) => {
    const { timer, writes, week } = await scenario(page, 14, 'change')
    await page.getByRole('button', { name: 'Revisar el cambio' }).tap()
    await expect(page.locator('.simulation summary')).toContainText('3 h 30 min')
    timer.days = week(17)
    await page.getByRole('button', { name: 'Guardar', exact: true }).tap()
    await expect(page.getByText(/El horario ha cambiado/).first()).toBeVisible()
    await page.getByRole('button', { name: 'Descartar', exact: true }).tap()
    await expect(page.locator('.simulation summary')).toContainText('0 min con cambios')
    await expect(page.locator('.cell[data-i="15"]')).toHaveClass(/slot-off/)
    await expect(page.getByText(/El horario ha cambiado/)).toHaveCount(0)
    expect(writes).toEqual([])
  })
})

test('CAL-33 records only a confirmed week and sends the expected original on explicit save', async ({
  page,
}) => {
  const { timer, week } = await scenario(page, 14, 'change')
  const requests: unknown[] = []
  await page.route('**/api/rooms/0/timer?type=0', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: timer })
    requests.push(route.request().postDataJSON())
    return route.fulfill({
      json: { saved: [0, 1, 2, 3, 4, 5, 6], week: { ...timer, days: week(15) }, failure: null },
    })
  })
  const activeTrial = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith('caleon.trials.'))
        .map((k) => JSON.parse(localStorage.getItem(k)!)[0]),
    )
  await page.getByRole('button', { name: 'Revisar el cambio' }).click()
  await expect(page.locator('.simulation summary')).toContainText('3 h 30 min')
  expect(await activeTrial()).toEqual([])
  expect(requests).toEqual([])
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await expect.poll(activeTrial).toMatchObject([
    {
      target: 21,
      expected: 9,
      count: 10,
      start: 15,
      end: 34,
      original: week(14),
      draft: week(15),
    },
  ])
  expect(requests).toEqual([{ days: Object.fromEntries(week(15).entries()), expected: week(14) }])
})

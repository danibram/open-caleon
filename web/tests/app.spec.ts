import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

const fixture = (file: string) => JSON.parse(readFileSync('src/mocks/' + file + '.json', 'utf8'))
test.beforeEach(async ({ page }) => {
  const state = fixture('state')
  state.updated = Math.floor(Date.now() / 1000)
  state.history_since = state.updated - 31 * 86400
  state.read_only = false
  state.mode_temps = {}
  const data: Record<string, unknown> = {
    state,
    history: fixture('history'),
    metrics: fixture('metrics'),
    backups: fixture('backups'),
    weather: { settings: { enabled: false }, status: {} },
    timer: fixture('timer'),
  }
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const file = url.pathname.split('/').pop()!
    await route.fulfill({
      json: url.pathname === '/api/weather/history' ? [] : (data[file] ?? []),
    })
  })
})
test('opening a room leaves the device alone', async ({ page }) => {
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push(req.url())
  })
  await page.goto('/#/room/0')
  await expect(page.getByRole('button', { name: 'Leer temperaturas' })).toBeVisible()
  expect(writes).toEqual([])
})
test('restore only writes the previewed categories', async ({ page }) => {
  const requests: Record<string, unknown>[] = []
  const changes = [{ what: 'Nombre', from: 'Viejo', to: 'Nuevo', room: 0 }]
  await page.route('**/restore', async (route) => {
    const body = route.request().postDataJSON()
    requests.push(body)
    await route.fulfill({
      json: { applied: body.apply, changes, menu_differences: [] },
    })
  })
  await page.goto('/#/backups')
  await page.locator('.bk-row').first().click()
  await page.getByLabel('Refrigeración').uncheck()
  await page.getByRole('button', { name: 'Restaurar…' }).click()
  await page.locator('dialog').getByRole('button', { name: 'Restaurar' }).click()
  await expect(page.getByText('Copia restaurada')).toBeVisible()
  expect(requests[1]).toMatchObject({
    apply: true,
    expected: changes,
    names: true,
    heating: true,
    cooling: false,
    temperatures: false,
  })
})
test('a partial week leaves only pending edits for retry', async ({ page }) => {
  const writes: string[][] = []
  const week = fixture('timer')
  await page.route('**/timer?type=*', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: week })
    const { days } = route.request().postDataJSON()
    const keys = Object.keys(days)
    writes.push(keys)
    const saved = [Number(keys[0])]
    week.days[saved[0]] = days[keys[0]]
    await route.fulfill({
      json: { saved, week, failure: keys.length > 1 ? 'timeout' : null },
    })
  })
  await page.goto('/#/timer/0')
  await page.locator('.brushes button').first().click()
  for (const d of [0, 1]) {
    await page.locator('.wrow').nth(d).click()
    await page.locator('.cell').first().click()
  }
  await expect(page.getByText('2 días cambiados')).toBeVisible()
  await page.waitForTimeout(650)
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await expect(page.getByText('1 día cambiado')).toBeVisible()
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await expect(page.getByText('Horario guardado en el termostato')).toBeVisible()
  expect(writes).toEqual([['0', '1'], ['1']])
})
test('analysis fits mobile, exports CSV and remembers alerts', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/#/charts')
  await page.getByRole('button', { name: 'Análisis' }).click()
  await expect(page.getByText('Comparar días')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.locator('.thermal-alert select').selectOption('60')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'CSV · 7 días' }).click()
  expect((await download).suggestedFilename()).toBe('caleon-7-dias.csv')
  await page.reload()
  await page.getByRole('button', { name: 'Análisis' }).click()
  await expect(page.locator('.thermal-alert select')).toHaveValue('60')
})
test('offline reload shows only a saved reading and reconnects', async ({ page, context }) => {
  await page.goto('/')
  await expect(page.locator('.room-card').first()).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText(/Última lectura ·/)).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(1)
  await context.setOffline(false)
  await expect(page.locator('.room-card').first()).toBeVisible()
})
test('thirty-day charts share one bounded history query and one metrics query', async ({
  page,
}) => {
  const queries: string[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.searchParams.get('hours') === '720') queries.push(url.pathname + url.search)
  })
  await page.goto('/#/charts')
  await page.getByRole('button', { name: '30 días' }).click()
  await expect.poll(() => queries.length).toBeGreaterThanOrEqual(2)
  await expect(page.locator('#c1 .line').first()).toBeAttached()
  await expect(page.locator('#c2 .line').first()).toBeAttached()
  expect(queries.sort()).toEqual(['/api/history?hours=720&points=1200', '/api/metrics?hours=720'])
  expect(errors).toEqual([])
})

test('home shows measured heating and warns about prolonged demand', async ({ page }) => {
  const now = Math.floor(Date.now() / 1000) - 5
  const rows = Array.from({ length: 61 }, (_, i) => [
    now - 3600 + i * 60,
    19,
    50,
    21,
    'regular',
    true,
    'heating',
  ])
  await page.route('**/api/history?*activity=true', (route) => route.fulfill({ json: { 0: rows } }))
  await page.addInitScript(() => localStorage.setItem('caleon.belowTargetMinutes', '60'))
  await page.goto('/')
  await expect(page.locator('.hero-facts')).toContainText('1 h 0 min')
  await expect(page.getByText(/al menos 60 min sin alcanzar/)).toBeVisible()
})

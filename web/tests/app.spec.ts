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
    settings: fixture('settings'),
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
test('performance fits mobile and exports seven days', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/#/charts')
  await page.getByRole('button', { name: 'Calefacción', exact: true }).click()
  await expect(page.getByText('Comparar días')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'CSV · 7 días' }).click()
  expect((await download).suggestedFilename()).toBe('caleon-7-dias.csv')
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

function observeWrites(page: import('@playwright/test').Page) {
  const writes: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET') writes.push(req.url())
  })
  return writes
}

async function sampleDemand(page: import('@playwright/test').Page) {
  const now = Math.floor(Date.now() / 1000)
  const points = [
    [now - 600, 0],
    [now - 480, 1],
    [now - 360, 0],
    [now - 240, 0],
  ]
  await page.route('**/api/metrics?*', (route) =>
    route.fulfill({
      json: {
        'Salidas · 116.J Demanda de energía': points,
        'Salidas · 116.A Bomba circuito': points,
      },
    }),
  )
  await page.route('**/api/history?*activity=true', (route) =>
    route.fulfill({
      json: {
        0: points.map(([t, on]) => [t, 18, 50, 21, 'regular', !!on, 'heating']),
      },
    }),
  )
}

test('CAL-13 efficiency distinguishes missing readings from measured demand and manual cost', async ({
  page,
}) => {
  const writes = observeWrites(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await sampleDemand(page)
  await page.goto('/#/charts')
  await page.getByRole('button', { name: 'Calefacción', exact: true }).click()
  await expect(page.locator('.eff-hero')).toHaveText('2 min')
  await expect(page.locator('.eff-kpis strong')).toHaveText(['1', '2 min', '2 min'])
  await page.getByRole('button', { name: '30 días' }).click()
  await expect(page.locator('.eff-calendar button')).toHaveCount(30)
  await page.getByText('Comparar días').click()
  await page.locator('.eff-calendar button').first().click()
  await expect(page.locator('.eff-advice').first()).toContainText('Sin datos')
  await page.locator('.eff-cost summary').click()
  await expect(page.locator('.eff-cost output')).toHaveCount(0)
  await page.getByLabel('Consumo en kWh').fill('100')
  await page.getByLabel('Precio en €/kWh').fill('0.2')
  await expect(page.locator('.eff-cost output')).toHaveText('20,00 €')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  expect(writes).toEqual([])
})

test('CAL-15 CAL-25 predictions stay in this browser without programming the thermostat', async ({
  page,
}) => {
  const writes = observeWrites(page)
  const now = Math.floor(Date.now() / 1000)
  const rows = [-14400, -7200].flatMap((offset) =>
    Array.from({ length: 13 }, (_, i) => [
      now + offset + i * 300,
      18 + i / 12,
      50,
      21,
      'regular',
      true,
      'heating',
    ]),
  )
  await page.route('**/api/history?*activity=true', (route) => route.fulfill({ json: { 0: rows } }))
  let requests = 0
  await page.route('**/api/weather', (route) =>
    route.fulfill({
      json: {
        settings: {
          enabled: true,
          selection: { location: { coordinates: { latitude: 40, longitude: -3 } } },
        },
        status: {},
      },
    }),
  )
  await page.route('**/api/weather/history?hours=721', (route) =>
    route.fulfill({
      json: [-12600, -5400].map((offset) => ({
        source: { provider: 'open-meteo', kind: 'observation', resolution_seconds: 3600 },
        sample: { ts: now + offset, temperature_c: 7 },
      })),
    }),
  )
  await page.route('**/api/weather/forecast', (route) => {
    requests++
    return route.fulfill({ json: [[now + 18000, 8]] })
  })
  await page.goto('/#/charts')
  await page.getByRole('button', { name: 'Calefacción', exact: true }).click()
  await page.locator('.room-line button').filter({ hasText: 'Salón' }).click()
  await page.getByText('Calcular un encendido puntual').click()
  await page.getByLabel('Objetivo °C').fill('23.5')
  const later = await page.evaluate(() =>
    new Date(Date.now() + 5 * 3600000).toTimeString().slice(0, 5),
  )
  await page.getByLabel('Hora deseada').fill(later)
  await expect(page.locator('.eff-plan [role=status]')).toContainText('60 min')
  expect(requests).toBe(0)
  await page.getByLabel(/Consultar la previsión/).check()
  await expect(page.locator('.eff-plan [role=status]')).toContainText('con clima similar')
  expect(requests).toBe(1)
  await page.getByRole('button', { name: 'Guardar para comparar' }).click()
  await page.reload()
  await page.getByText('Calcular un encendido puntual').click()
  await page.getByText('Mis estimaciones · 1').click()
  await expect(page.locator('.eff-result')).toContainText('Pendiente')
  await page.getByRole('combobox', { name: 'Habitación', exact: true }).selectOption('1')
  await expect(page.locator('.eff-plan h3')).toContainText('Dormitorio')
  await expect(page.locator('.eff-result')).toHaveCount(0)
  await expect(page.getByText('Mis estimaciones · 1')).toHaveCount(0)
  expect(writes).toEqual([])
})

test('CAL-17 installation shows each observed transition and respects reduced motion', async ({
  page,
}) => {
  await sampleDemand(page)
  const state = fixture('state')
  state.updated = Math.floor(Date.now() / 1000)
  state.rooms[0].outputs[0].on = true
  for (const metric of state.status) if (metric.group === 'Salidas') metric.value = 1
  await page.route('**/api/state', (route) => route.fulfill({ json: state }))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#/status')
  await expect(page.locator('.circuit-main')).toContainText('Demanda activa')
  await expect(page.locator('.lead').first()).toContainText('Calefacción activa en Salón.')
  await expect(page.locator('.circuit-branches a').first()).toContainText('Calentando')
  expect(await page.locator('.rotor').evaluate((el) => getComputedStyle(el).animationName)).toBe(
    'none',
  )
  await expect(page.locator('#activityChart .lane')).toHaveCount(5)
  await expect(page.locator('.circuit-log time')).toHaveCount(6)
  await expect(
    page.locator('.circuit-log li').filter({ hasText: 'Demanda de caldera' }),
  ).toHaveText([/Fin/, /Inicio/])
  await expect(page.locator('.circuit-log')).toContainText('no indican')
})

test('CAL-18 schedule comparison follows the draft and discards without writing', async ({
  page,
}) => {
  const writes = observeWrites(page)
  await page.goto('/#/timer/0')
  await page.locator('.simulation summary').click()
  await page.locator('.brushes button').first().click()
  await page.locator('.wrow').first().click()
  await page.locator('.cell').first().click()
  await expect(page.locator('.simulation summary')).toContainText('30 min con cambios')
  await expect(page.locator('.sim-day')).toContainText('00:00–00:30')
  await expect(page.locator('.sim-line')).toHaveCount(2)
  await page.getByRole('button', { name: 'Descartar' }).click()
  await expect(page.locator('.simulation summary')).toContainText('0 min con cambios')
  await expect(page.locator('.sim-day')).toHaveCount(0)
  expect(writes).toEqual([])
})

test('CAL-19 wall fits a tablet and blocks read-only controls', async ({ page }) => {
  const writes = observeWrites(page)
  const state = fixture('state')
  state.updated = Math.floor(Date.now() / 1000)
  state.read_only = true
  await page.route('**/api/state', (route) => route.fulfill({ json: state }))
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto('/#/wall')
  await expect(page.locator('.wall-grid .card')).toHaveCount(3)
  await expect(page.locator('.wall-grid .round').first()).toBeDisabled()
  await expect(page.locator('.wall-grid .modes button').first()).toBeDisabled()
  await expect(page.locator('.wall p')).toContainText('Solo lectura')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024)
  await page.getByRole('link', { name: 'Salir' }).click()
  await expect(page.locator('.room-card').first()).toBeVisible()
  expect(writes).toEqual([])
})

async function multiroom(page: import('@playwright/test').Page, count = 3) {
  const state = fixture('state')
  const now = Math.floor(Date.now() / 1000) - 2
  state.updated = now
  state.history_since = now - 31 * 86400
  state.rooms = Array.from({ length: count }, (_, i) => ({
    ...state.rooms[i % 3],
    name: i ? 'Estancia ' + i : 'Salón',
    id: i,
    type: 'room' + i,
    outputs: i
      ? []
      : [
          { zone: 'B', label: '116.B Zona B', on: true },
          { zone: 'E', label: '116.E Zona E', on: false },
        ],
  }))
  const points = [
    [now - 1200, 1],
    [now - 600, 1],
    [now - 480, 1],
    [now - 360, 0],
    [now - 240, 0],
  ]
  const history = Object.fromEntries(
    state.rooms.map((r: { id: number }) => [
      r.id,
      points.map(([t, on]) => [t, 18 + r.id * 0.5, 50, 21, 'regular', !!on, 'heating']),
    ]),
  )
  const metrics = {
    'Salidas · 116.B Zona B': points,
    'Salidas · 116.E Zona E': points.map(([t, on]) => [t, t === now - 480 ? 0 : on]),
    'Salidas · 116.J Demanda de energía': points,
  }
  await page.route('**/api/state', (route) => route.fulfill({ json: state }))
  await page.route('**/api/history?*', (route) => route.fulfill({ json: history }))
  await page.route('**/api/metrics?*', (route) => route.fulfill({ json: metrics }))
}

test('CAL-21 shared filters survive navigation and reload', async ({ page }) => {
  await multiroom(page)
  await page.goto('/#/charts')
  await page.getByRole('combobox', { name: 'Habitación', exact: true }).selectOption('0')
  await page.getByRole('button', { name: '30 días' }).click()
  await expect(page.locator('#l1')).toContainText('Salón')
  await expect(page.locator('#l1')).not.toContainText('Estancia')
  for (const name of ['Calefacción', 'Evolución']) {
    await page.getByRole('button', { name, exact: true }).click()
    await page.reload()
    await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('combobox', { name: 'Habitación', exact: true })).toHaveValue('0')
    await expect(page.locator('#cRange .active')).toHaveText('30 días')
  }
})

test('the whole house shows one strip per room on a shared scale', async ({ page }) => {
  await multiroom(page, 20)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/#/charts?hours=6')
  const strips = page.locator('#c1 .room-strip')
  await expect(strips).toHaveCount(20)
  await expect(strips.last().locator('.line')).toBeAttached()
  await expect(strips.first().locator('.hband').first()).toBeAttached()
  const scale = (i: number) => strips.nth(i).locator('svg text').allTextContents()
  expect(await scale(0)).toEqual(await scale(19))
  await expect(page.locator('.chart-tip .rd-row').filter({ hasText: 'Estancia 19' })).toHaveCount(1)
  await expect(page.locator('.chart-tip .rd-head')).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})

test('the arrows walk through the rooms and keep the view and period', async ({ page }) => {
  await multiroom(page)
  await page.setViewportSize({ width: 375, height: 812 })
  const rooms = page.getByRole('combobox', { name: 'Habitación', exact: true })
  const next = page.getByRole('button', { name: 'Habitación siguiente' })
  for (const view of ['calefaccion', 'evolucion']) {
    await page.goto('/#/charts?hours=24&view=' + view)
    for (const id of ['0', '1', '2', '', '0']) {
      await next.click()
      await expect(rooms).toHaveValue(id)
    }
    await page.getByRole('button', { name: 'Habitación anterior' }).click()
    await expect(rooms).toHaveValue('')
    await expect(page).toHaveURL(new RegExp('view=' + view + '&hours=24'))
    await expect(page.locator('#cRange .active')).toHaveText('24 h')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  }
})

test('links to the two screens that became one still open it', async ({ page }) => {
  await multiroom(page)
  for (const view of ['rendimiento', 'planificar']) {
    await page.goto('/#/charts?view=' + view + '&room=1')
    await expect(page.locator('.eff-summary h3')).toHaveText('Calefacción en Estancia 1')
    await expect(page.locator('.comfort')).toBeVisible()
    await page.goto('/#/')
  }
})

test('suggestions use thirty days whatever the period on screen', async ({ page }) => {
  await multiroom(page)
  const metrics = new Set<string | null>()
  const history = new Set<string | null>()
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname === '/api/metrics') metrics.add(url.searchParams.get('hours'))
    if (url.pathname === '/api/history' && url.searchParams.has('activity'))
      history.add(url.searchParams.get('hours'))
  })
  await page.goto('/#/charts?view=calefaccion&hours=24')
  await expect(page.locator('.room-tip').first()).not.toHaveText('…')
  await expect(page.locator('.eff-summary')).toContainText('de las 24 h del periodo')
  expect([...metrics].sort()).toEqual(['24', '720'])
  expect([...history]).toEqual(['720'])
})

test('performance separates heating share from data coverage', async ({ page }) => {
  await multiroom(page)
  await page.goto('/#/charts?view=calefaccion')
  await expect(page.locator('.eff-summary')).toContainText('% del tiempo con lecturas')
  await expect(page.locator('.eff-summary')).toContainText('h de las 168 h del periodo')
})

test('CAL-22 sortable room table and one detail fit twenty rooms on mobile', async ({ page }) => {
  await multiroom(page, 20)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/#/charts?view=calefaccion')
  await expect(page.locator('.room-line')).toHaveCount(20)
  await expect(page.locator('.room-tip')).toHaveCount(20)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.getByRole('button', { name: 'Media', exact: true }).click()
  await expect(page.locator('.room-line').first()).toContainText('Estancia 19')
  await page.getByLabel('Buscar habitación').fill('Salón')
  await expect(page.locator('.room-line')).toHaveCount(1)
  await page.locator('.room-line button').click()
  await expect(page.locator('.room-report .chart .line').first()).toBeAttached()
  await expect(page.getByRole('button', { name: 'Ver evolución' })).toBeVisible()
  await expect(page.locator('.eff-kpis')).toContainText('De noche')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await expect(page.locator('.eff-plan h3')).toContainText('Salón')
})

test('CAL-23 CAL-29 each room appears once and overlapping outputs count once', async ({
  page,
}) => {
  await multiroom(page)
  await page.goto('/#/charts?view=calefaccion&room=0&zone=E')
  const rooms = page.getByRole('combobox', { name: 'Habitación', exact: true })
  await expect(rooms.locator('option')).toHaveText([
    'Toda la casa',
    'Salón',
    'Estancia 1',
    'Estancia 2',
  ])
  await expect(page.locator('.eff-hero')).toHaveText('4 min')
  await expect(page.locator('.eff-summary h3')).toHaveText('Calefacción en Salón')
  await expect(page.locator('body')).not.toContainText(/\bzonas?\b|válvulas?|circuitos?/i)
  await page.getByRole('button', { name: 'Ver evolución' }).click()
  await expect(page).not.toHaveURL(/zone=/)
  await expect(rooms).toHaveValue('0')
  await expect(page.locator('#l1')).toContainText('Salón')
  await expect(page.locator('body')).not.toContainText(/\bzonas?\b/i)
  await rooms.selectOption('')
  await page.getByRole('button', { name: 'Calefacción', exact: true }).click()
  await expect(page.locator('.eff-summary h3')).toHaveText('Demanda de caldera')
  await page.goto('/#/status')
  await expect(page.locator('.circuit-branches a')).toHaveCount(3)
  await expect(page.locator('.circuit-branches a').first()).toContainText('Calentando')
  await expect(page.locator('body')).not.toContainText(/\bzonas?\b|válvulas?|circuitos?/i)
  await page.goto('/#/settings')
  await expect(page.locator('.thermal-alert')).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/\bzonas?\b/i)
})

test('CAL-24 manual comparison, scoped CSV and whole house cost', async ({ page }) => {
  await multiroom(page)
  await page.goto('/#/charts?view=calefaccion')
  await expect(page.locator('.eff-cost summary')).toBeVisible()
  await page.getByRole('combobox', { name: 'Habitación', exact: true }).selectOption('1')
  await expect(page.locator('.eff-cost')).toHaveCount(0)
  await expect(page.locator('.eff-calendar button')).toHaveCount(7)
  await page.getByText('Comparar días').click()
  await page.getByLabel('Primer día').selectOption('4')
  await page.getByLabel('Segundo día').selectOption('6')
  await page.locator('.compare-rooms summary').click()
  await expect(page.locator('.compare-rooms tbody tr')).toHaveCount(1)
  await expect(page.locator('.compare-rooms tbody tr')).toContainText('Estancia 1')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'CSV · 7 días' }).click()
  const content = readFileSync(await (await download).path(), 'utf8')
    .trim()
    .split('\n')
    .slice(1)
  expect(content.length).toBe(5)
  expect(content.every((line) => line.split(',')[1] === '"1"')).toBe(true)
})

test('CAL-26 the threshold belongs to settings and triggers a home warning', async ({ page }) => {
  const now = Math.floor(Date.now() / 1000) - 2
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
  await page.goto('/#/settings')
  await page.locator('.thermal-alert select').selectOption('60')
  await page.reload()
  await expect(page.locator('.thermal-alert select')).toHaveValue('60')
  await page.goto('/#/charts?view=calefaccion')
  await expect(page.locator('.room-table')).toBeVisible()
  await expect(page.locator('.thermal-alert')).toHaveCount(0)
  await page.goto('/#/')
  await expect(page.getByText(/al menos 60 min sin alcanzar/)).toBeVisible()
})

test('CAL-27 keyboard help stays in view and never changes the selection', async ({ page }) => {
  const writes = observeWrites(page)
  await sampleDemand(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/#/charts?view=calefaccion&hours=168')
  const info = page.getByRole('button', { name: 'Información sobre Bomba' })
  await info.focus()
  await page.keyboard.press('Enter')
  const note = page.getByRole('dialog', { name: 'Bomba' })
  await expect(note).toBeVisible()
  await expect(note).toContainText('mueve el agua')
  await expect(note).toBeFocused()
  const rect = await note.boundingBox()
  expect(rect!.x).toBeGreaterThanOrEqual(0)
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(375)
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(812)
  await page.keyboard.press('Escape')
  await expect(note).toBeHidden()
  await expect(info).toBeFocused()
  await page.getByRole('button', { name: 'Información sobre Actividad por habitación' }).click()
  await expect(page.getByRole('dialog')).toContainText('De noche')
  await page.getByRole('button', { name: 'Cerrar ayuda' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Información sobre Coste de la calefacción' }).click()
  await expect(page.getByRole('dialog')).toContainText('contador')
  await expect(page.locator('.eff-cost details')).not.toHaveAttribute('open')
  await page.mouse.click(10, 100)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('#cRange .active')).toHaveText('7 días')
  expect(writes).toEqual([])
})

test.describe('CAL-27 touch help', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } })
  test('opens on touch and keeps the simulated schedule intact', async ({ page }) => {
    const writes = observeWrites(page)
    await page.goto('/#/charts?view=calefaccion&room=0')
    await page.getByText('Calcular un encendido puntual').tap()
    await page.getByLabel('Objetivo °C').fill('22')
    const info = page.getByRole('button', { name: 'Información sobre Planificar el uso' })
    await info.tap()
    await expect(page.getByRole('dialog')).toContainText('antes de entrar')
    await page.getByRole('button', { name: 'Cerrar ayuda' }).tap()
    await expect(page.getByLabel('Objetivo °C')).toHaveValue('22')
    await page.goto('/#/settings')
    await page.getByRole('button', { name: 'Información sobre Aviso de temperatura' }).tap()
    await expect(page.getByRole('dialog')).toContainText('La consigna es la temperatura objetivo')
    expect(writes).toEqual([])
  })
})

test('CAL-28 cooling overnight with heating off does not imply a wake-up schedule', async ({
  page,
}) => {
  const state = fixture('state')
  state.updated = Math.floor(Date.now() / 1000)
  state.history_since = state.updated - 31 * 86400
  state.rooms[1].name = 'Estudio'
  state.rooms[1].mode = 'off'
  const start = await page.evaluate(() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    d.setHours(1, 0, 0, 0)
    return d.getTime() / 1000
  })
  const night = Array.from({ length: 13 }, (_, i) => [
    start + i * 300,
    21 - i / 12,
    50,
    null,
    'off',
    false,
    'heating',
  ])
  const heating = night.map(([t]) => [t, 19, 50, 21, 'regular', true, 'heating'])
  await page.route('**/api/state', (route) => route.fulfill({ json: state }))
  await page.route('**/api/history?*activity=true', (route) =>
    route.fulfill({ json: { 0: heating, 1: night } }),
  )
  await page.goto('/#/charts?view=calefaccion')
  const studio = page.locator('.room-line').filter({ hasText: 'Estudio' })
  await expect(studio).toContainText('−6,0°')
  await expect(page.locator('.eff')).not.toContainText(/despertar|adelantar el encendido/)
  await studio.getByRole('button').click()
  await expect(page.locator('.eff-kpis')).toContainText('−6,0°')
  await expect(page.locator('.eff')).not.toContainText(/despertar|adelantar el encendido/)
})

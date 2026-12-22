import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

for (const width of [375, 1280]) {
  test('CAL-41 recommendations explain timing and temperature at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const state = JSON.parse(readFileSync('src/mocks/state.json', 'utf8'))
    state.updated = Math.floor(Date.now() / 1000)
    const week = Array.from({ length: 7 }, () => Array(48).fill('regular').fill('turbo', 17, 22))
    state.rooms = ['Sala', 'Biblioteca'].map((name, id) => ({
      ...state.rooms[0],
      name,
      id,
      season: 'heating',
      vacation: '',
      outputs: [],
      week,
    }))
    const temps = { regular: 21.5, turbo: 22.5 }
    state.mode_temps = { 0: temps, 1: temps }
    const cold = [],
      warm = [],
      weather = []
    for (let day = 10; day > 0; day--) {
      const date = new Date()
      date.setDate(date.getDate() - day)
      const start = date.setHours(8, 30, 0, 0) / 1000
      for (let h = 0; h < 3; h++)
        weather.push({
          sample: { ts: start - 1800 - h * 3600, temperature_c: day > 5 ? 4 : 12 },
          source: { kind: 'observation' },
        })
      for (let m = -31; m <= 150; m++) {
        const tail = [
          null,
          m < 0 ? 21.5 : 22.5,
          m < 0 ? 'regular' : 'turbo',
          m >= 0 && m < 60,
          'heating',
        ]
        cold.push([start + 60 * m, m < 35 ? 21.7 : m < 60 ? 22.5 : 23.6, ...tail])
        warm.push([start + 60 * m, m < 60 ? 22.6 : 23.6, ...tail])
      }
    }
    const writes: string[] = []
    await page.route('**/api/**', (route) => {
      const req = route.request()
      if (req.method() !== 'GET') writes.push(req.url())
      const routes: Record<string, unknown> = {
        '/api/state': state,
        '/api/weather/history': weather,
        '/api/history': { 0: cold, 1: warm },
      }
      return route.fulfill({ json: routes[new URL(req.url()).pathname] ?? {} })
    })
    await page.goto('/#/charts?view=calefaccion')
    await expect(page.locator('.room-tip')).toHaveCount(2)
    await expect(page.locator('.room-tip td[data-trial=true]')).toHaveText([
      /Probar (de 08:00 a 10:30|Confort a 22,0 °C)/,
      /Probar (de 08:00 a 10:30|Confort a 22,0 °C)/,
    ])
    await page.locator('.room-line button').filter({ hasText: 'Sala' }).click()
    const rooms = page.locator('.comfort article')
    await expect(rooms).toHaveCount(1)
    await expect(rooms.first()).toContainText('Probar de 08:00 a 10:30')
    await expect(rooms.first()).toContainText('35 min')
    await rooms.first().getByText('Ver por qué').click()
    await expect(rooms.first().getByText('Días más fríos')).toBeVisible()
    await expect(rooms.first()).toContainText('4,0 °C')
    await expect(rooms.first()).toContainText('12,0 °C')
    await expect(rooms.first()).toContainText('7 días')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await page.getByRole('combobox', { name: 'Habitación', exact: true }).selectOption('1')
    await expect(rooms.first()).toContainText('Probar Confort a 22,0 °C')
    await expect(rooms.first()).toContainText('todas las franjas')
    expect(writes).toEqual([])
  })
}

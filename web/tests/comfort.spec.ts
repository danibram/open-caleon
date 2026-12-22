import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

for (const width of [375, 1280]) {
  test(
    'CAL-37 compares complete heating windows at ' + width + 'px with no writes',
    async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const state = JSON.parse(readFileSync('src/mocks/state.json', 'utf8'))
      const now = Math.floor(Date.now() / 1000)
      const week = Array.from({ length: 7 }, () =>
        Array.from({ length: 48 }, (_, i) => (i >= 33 && i < 37 ? 'turbo' : 'regular')),
      )
      const room = {
        ...state.rooms[0],
        id: 11,
        name: 'Sala de lectura',
        season: 'heating',
        week,
        vacation: '',
        outputs: [],
      }
      state.rooms = [
        room,
        { ...room, id: 19, name: 'Taller' },
        { ...room, id: 20, type: 'outdoor', name: 'Exterior' },
      ]
      state.updated = now
      state.mode_temps = { 11: { turbo: 22.5, regular: 21.5 }, 19: { turbo: 20 } }
      const rows = [],
        demand = []
      for (let d = 7; d > 0; d--) {
        const day = new Date()
        day.setDate(day.getDate() - d)
        const t = day.setHours(16, 30, 0, 0) / 1000
        for (let m = -60; m <= 160; m++) {
          const on = m >= 10 && m < 100
          const turbo = m >= 0 && m < 120
          rows.push([
            t + m * 60,
            22.7,
            null,
            turbo ? 22.5 : 21.5,
            turbo ? 'turbo' : 'regular',
            on,
            'heating',
          ])
          demand.push([t + m * 60, Number(on)])
        }
      }
      const writes: string[] = []
      await page.route('**/api/**', (route) => {
        const req = route.request()
        if (req.method() !== 'GET') writes.push(req.url())
        const routes: Record<string, unknown> = {
          '/api/state': state,
          '/api/weather/history': [],
          '/api/history': { 11: rows, 19: rows.map((r) => [...r.slice(0, 5), false, 'heating']) },
          '/api/metrics': { 'Salidas · Demanda de energía': demand },
        }
        return route.fulfill({ json: routes[new URL(req.url()).pathname] ?? {} })
      })
      await page.goto('/#/charts?view=calefaccion')
      const tips = page.locator('.room-tip')
      const pick = (name: string) => page.locator('.room-line button').filter({ hasText: name })
      await expect(tips).toHaveCount(2)
      await expect(tips.filter({ hasText: 'Faltan días completos · 0 de 5' })).toHaveCount(1)
      await expect(tips.filter({ hasText: 'Probar a terminar a las 18:00' })).toHaveCount(1)
      await expect(page.locator('.room-lead')).toContainText('Una habitación tiene un cambio')
      await pick('Taller').click()
      const card = page.locator('.comfort article')
      await expect(card).toContainText('Faltan días completos')
      await expect(card).toContainText('Otros 7 días tenían un objetivo distinto')
      await page.goBack()
      await pick('Sala de lectura').click()
      await expect(card).toContainText('Probar a terminar a las 18:00')
      await page.getByText('Comparar horarios', { exact: true }).click()
      const stats = page.locator('.trim-stats b')
      await expect(stats).toHaveText(['7 de 7', '70 min', '70 min'])
      await page.getByRole('button', { name: 'Horario actual', exact: true }).click()
      await expect(stats).toHaveText(['0 de 7', '0 min', '0 min'])
      await page.locator('.trim-control select').first().selectOption('1')
      await expect(stats).toHaveText(['7 de 7', '140 min', '140 min'])
      await page.locator('.trim-control select').last().selectOption('3')
      await expect(stats).toHaveText(['7 de 7', '210 min', '210 min'])
      await page.getByRole('button', { name: 'Quitar franja' }).click()
      await expect(stats).toHaveText(['7 de 7', '630 min', '630 min'])
      await expect(page.locator('.trim-track')).toHaveCount(7)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      await page.getByRole('combobox', { name: 'Habitación', exact: true }).selectOption('19')
      await expect(card).toHaveCount(1)
      await page.getByText('Proponer un horario según').click()
      await expect(page.locator('.usage-form')).toBeVisible()
      await expect(page.locator('.trim')).toHaveCount(0)
      expect(writes).toEqual([])
    },
  )
}

import { readFileSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

const url = '/#/charts?view=calefaccion&room=0'
const key = (device: string) => 'caleon.usage.1.' + device + '.0'
const stored = (page: Page, device: string) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), key(device))

/** the form is folded until the room has saved preferences */
const openUsage = (page: Page) => page.getByText('Proponer un horario según').click()

async function study(page: Page) {
  const state = JSON.parse(readFileSync('src/mocks/state.json', 'utf8'))
  state.device = 'first'
  state.updated = Math.floor(Date.now() / 1000)
  state.history_since = state.updated - 31 * 86400
  state.rooms[0].name = 'Estudio'
  state.rooms[0].mode = 'off'
  state.rooms[0].week = Array.from({ length: 7 }, () => Array(48).fill('off'))
  state.mode_temps = { 0: { off: 6, regular: 21, eco: 18 }, 1: { regular: 20 } }
  const writes: string[] = []
  await page.route('**/api/**', (route) => {
    const req = route.request()
    if (req.method() !== 'GET') writes.push(req.url())
    const path = new URL(req.url()).pathname
    const data: Record<string, unknown> = {
      '/api/state': state,
      '/api/weather': { settings: { enabled: false }, status: {} },
      '/api/weather/history': [],
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto(url)
  await openUsage(page)
  const form = page.locator('.usage-form')
  const field = (name: string) => form.getByRole('combobox', { name, exact: true })
  const apply = form.getByRole('button', { name: 'Ver propuesta' })
  const result = page.locator('.usage-result')
  await expect(form).toBeVisible()
  return { state, writes, form, field, apply, result }
}

test('CAL-30 planning is opt-in and protects the time before arrival', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const { field, apply, result, form, writes } = await study(page)
  await expect(result).toHaveCount(0)
  expect(await stored(page, 'first')).toBeNull()
  await expect(field('Temperatura').locator('option')).toHaveCount(2)
  await expect(field('Temperatura').locator('option[value="off"]')).toHaveCount(0)
  await field('Entrada').selectOption({ label: '09:00' })
  await field('Salida').selectOption({ label: '17:00' })
  await field('Temperatura').selectOption('regular')
  await expect(field('Adelantar el inicio')).toHaveValue('0')
  await expect(form).toContainText('a partir de las 09:00')
  await apply.click()
  await expect(result).toHaveCount(1)
  expect(await stored(page, 'first')).toEqual({
    days: [0, 1, 2, 3, 4],
    enter: 18,
    leave: 34,
    mode: 'regular',
    advance: 0,
  })
  await page.reload()
  await expect(result).toHaveCount(1)
  await page.getByRole('button', { name: 'Editar uso' }).click()
  await field('Entrada').selectOption('34')
  await expect(apply).toBeDisabled()
  await expect(result).toHaveCount(0)
  await form.getByRole('button', { name: 'Borrar preferencias' }).click()
  expect(await stored(page, 'first')).toBeNull()
  await expect(result).toHaveCount(0)
  expect(writes).toEqual([])
})

test('CAL-30 weekend and overnight preferences stay with each room and device', async ({
  page,
}) => {
  const { state, field, apply, form, result, writes } = await study(page)
  await field('Días de uso').selectOption('5,6')
  await field('Entrada').selectOption('45')
  await field('Salida').selectOption('13')
  await field('Temperatura').selectOption('eco')
  await field('Adelantar el inicio').selectOption('2')
  await expect(form).toContainText('día siguiente')
  await expect(form).toContainText('a partir de las 21:30')
  await apply.click()
  const weekend = { days: [5, 6], enter: 45, leave: 13, mode: 'eco', advance: 2 }
  expect(await stored(page, 'first')).toEqual(weekend)
  state.device = 'second'
  await page.reload()
  await openUsage(page)
  await expect(form).toBeVisible()
  await expect(result).toHaveCount(0)
  await field('Días de uso').selectOption('custom')
  await form.getByRole('button', { name: 'Sábado' }).click()
  await field('Entrada').selectOption('1')
  await field('Adelantar el inicio').selectOption('8')
  await expect(form).toContainText('día anterior')
  await apply.click()
  expect(await stored(page, 'second')).toMatchObject({
    days: [0, 1, 2, 3, 4, 5],
    enter: 1,
    advance: 8,
  })
  expect(await stored(page, 'first')).toEqual(weekend)
  state.device = 'first'
  await page.reload()
  await page.getByRole('button', { name: 'Editar uso' }).click()
  await expect(field('Entrada')).toHaveValue('45')
  await expect(field('Salida')).toHaveValue('13')
  await page.goto('/#/charts?view=calefaccion&room=1')
  await openUsage(page)
  await expect(field('Entrada')).toHaveValue('18')
  await expect(result).toHaveCount(0)
  expect(writes).toEqual([])
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  comfortReports,
  outdoorObservations,
  type ComfortReport,
} from '../src/efficiency/comfort.ts'
import { headline, periodTitle } from '../src/efficiency/advice.ts'
import type { Room } from '../src/api/types.ts'

const t = new Date(2026, 11, 7, 8).getTime() / 1000
function fixture() {
  const week = Array.from({ length: 7 }, () => Array(48).fill('regular'))
  week[0].fill('turbo', 16, 18)
  const room = { id: 1, week, season: 'heating', outputs: [] }
  const data = Array.from({ length: 91 }, (_, i) => {
    const m = i - 30
    return [
      t + 60 * m,
      m < 10 ? 21 : m < 30 ? 22 : 23,
      null,
      m < 0 ? 20 : 22,
      m < 0 ? 'regular' : 'turbo',
      m >= 0 && m < 25,
      'heating',
    ]
  })
  const weather = [-3, -2, -1, 0, 1].map((h) => [t + h * 3600, h === 1 ? 80 : 8 + h])
  const day = () =>
    comfortReports(
      { rooms: [room], mode_temps: { 1: { turbo: 22 } } },
      { 1: data },
      {},
      t + 3600,
      weather,
    )[1][0].observations[0]
  return { day, data, weather }
}
test('CAL-39 measures time in seconds and weights readings by their duration', () => {
  const { day, data } = fixture()
  data.splice(32, 3)
  const d = day()
  assert.equal(d.timeToMinimum, 600)
  assert.equal(d.beforeIdle, true)
  assert.equal(d.final, 23)
  assert.equal(d.mean, (21 * 10 + 22 * 20 + 23 * 30) / 60)
  assert.equal(d.hotAfterHeat, 1800)
  assert.equal(d.above, 1800)
  assert.equal(d.minimum, 21)
})
test('CAL-39 does not count ambient warmth as heat from the room and rejects gaps', () => {
  const { day, data } = fixture()
  data.forEach((r) => (r[5] = false))
  data[0][5] = true
  assert.equal(day().hotAfterHeat, 0)
  assert.equal(day().beforeIdle, false)
  data.splice(54, 5)
  assert.equal(day(), undefined)
})
test('CAL-39 uses three consecutive outdoor observations up to entry and never a forecast', () => {
  const { day, weather } = fixture()
  assert.equal(day().outdoor, 7)
  weather.splice(2, 1)
  assert.equal(day().outdoor, null)
  assert.deepEqual(
    outdoorObservations(
      ['estimate', 'observation', 'reanalysis'].map((kind, i) => ({
        source: { kind },
        sample: { ts: t + i, temperature_c: i },
      })),
    ),
    [[t + 1, 1]],
  )
})
test('CAL-39 distinguishes never reaching the band, immediate comfort and missing prehistory', () => {
  const { day, data } = fixture()
  data.splice(0, 30)
  data.forEach((r) => (r[1] = 21))
  assert.equal(day().timeToMinimum, null)
  assert.equal(day().beforeIdle, false)
  data[0][1] = 21.5
  assert.equal(day().timeToMinimum, 0)
  data[3][4] = 'regular'
  assert.equal(day(), undefined)
})
test('CAL-39 includes a partial interval in the minimum and measures the lower threshold', () => {
  const { day, data } = fixture()
  data.forEach((r) => {
    r[0] += 30
    r[1] = 25
  })
  data[29][1] = 20
  assert.equal(day().minimum, 20)
  assert.equal(day().below, 30)
  assert.equal(day().timeToMinimum, 0)
})
test('CAL-39 excludes residual heat from the previous mode', () => {
  const { day, data } = fixture()
  data.forEach((r, i) => {
    r[0] += 30
    r[1] = 23.4
    r[5] = i === 29
  })
  assert.equal(day().hotAfterHeat, 0)
})
test('CAL-39 sorts outdoor measurements before grouping', () => {
  const points = [3, 2, 1].map((ts) => ({
    source: { kind: 'observation' },
    sample: { ts, temperature_c: 4 },
  }))
  assert.deepEqual(outdoorObservations(points), [
    [1, 4],
    [2, 4],
    [3, 4],
  ])
})
test('the list of the house gives each room one line', () => {
  const room = { season: 'heating', vacation: '', week: [['turbo', 'regular']] } as unknown as Room
  const report = (start: number, days: number) =>
    ({ start, length: 4, observations: Array(days).fill({}) }) as unknown as ComfortReport
  assert.deepEqual(headline(room, [report(10, 0)], { turbo: 22 }), {
    trial: false,
    text: 'Faltan días completos · 0 de 5',
  })
  assert.equal(headline(room, [], {}).text, 'Falta la temperatura de Confort.')
  assert.equal(periodTitle(report(17, 5), 'advance'), 'Probar a empezar a las 08:00')
  assert.equal(
    periodTitle(report(0, 5), 'advance'),
    'Probar a empezar a las 23:30 del día anterior',
  )
})

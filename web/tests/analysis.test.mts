import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bounds, onIntervals } from '../src/charts/lineChart.ts'
import { stateLine } from '../src/lib/rooms.ts'
import type { Room } from '../src/api/types.ts'
import {
  belowTarget,
  dayWindow,
  daily,
  heatPerDegree,
  homeHeating,
  csv,
  rate,
  type Reading,
} from '../src/lib/thermal.ts'

const row = (ts: number, t = 19, on = true): Reading => [ts, t, 50, 21, 'regular', on, 'heating']

test('thirty days of measurements and targets for three rooms', () => {
  const points = Array.from({ length: 43200 }, (_, i): [number, number] => [
    i * 60,
    i % 2 ? 18 : 22,
  ])
  assert.deepEqual(bounds(Array.from({ length: 6 }, () => ({ points }))), [18, 22])
})
test('overlapping valve intervals count once and gaps do not count', () => {
  assert.deepEqual(
    onIntervals(
      {
        a: [
          [0, 1],
          [60, 0],
          [900, 1],
        ],
        b: [
          [0, 0],
          [30, 1],
          [120, 0],
        ],
      },
      ['a', 'b'],
    ),
    [
      [0, 120],
      [900, 960],
    ],
  )
})
test('daily limits split intervals across midnight and ignore missing coverage', () => {
  const rows = [row(0), row(60), row(960), row(1020)]
  assert.equal(daily(rows, [30, 1000]).active, 70)
  assert.equal(daily([row(0), row(960)], [0, 1200]).active, null)
  assert.equal(daily([row(0, 20, false), row(60)], [0, 60]).active, 0)
})
test('local dates account for daylight saving', () => {
  const old = process.env.TZ
  try {
    process.env.TZ = 'Europe/Madrid'
    const [a, b] = dayWindow(1, new Date(2026, 2, 30, 12))
    const [c, d] = dayWindow(1, new Date(2026, 9, 26, 12))
    assert.equal(b - a, 23 * 3600)
    assert.equal(d - c, 25 * 3600)
  } finally {
    if (old) process.env.TZ = old
    else delete process.env.TZ
  }
})
test('a single cycle cannot predict the start time', () => {
  const cycle = Array.from({ length: 13 }, (_, i) => row(i * 300, 18 + i / 12))
  assert.equal(rate(cycle, true), null)
  const speed = rate([...cycle, ...cycle.map((r) => row(r[0] + 7200, r[1]!))], true)
  assert.equal(speed, 1)
  assert.equal(3600 / speed!, 3600)
  assert.equal(
    rate(
      [...cycle, ...cycle].map((r, i) => row(i * 300, 39 - r[1]!, false)),
      false,
    ),
    null,
  )
})
test('an alert requires continuous demand, a constant target and fresh data', () => {
  const rows = Array.from({ length: 31 }, (_, i) => row(i * 60))
  assert.equal(belowTarget(rows, 30, 1800), true)
  assert.equal(belowTarget(rows, 30, 2200), false)
  assert.equal(belowTarget([...rows.slice(0, 3), ...rows.slice(20)], 30, 1800), false)
  rows[12][3] = 22
  assert.equal(belowTarget(rows, 30, 1800), false)
})
test('CSV preserves nulls and quotes and escapes formulas', () => {
  const r = row(0)
  r[1] = null
  r[4] = '=x"y'
  assert.match(csv({ 0: [r] }), /,,50,21,"'=x""y",true,"heating"/)
})

test('home counts simultaneous heating once and excludes gaps and cooling', () => {
  const cooling = row(180)
  cooling[6] = 'cooling'
  assert.deepEqual(
    homeHeating({
      a: [row(0), row(120, 19, false), row(180), row(600)],
      b: [row(30), row(150), cooling, row(240)],
    }),
    { active: 180, measured: 180 },
  )
})

test('heating per degree counts the rise after the heating stops', () => {
  const cycle = (t0: number): Reading[] =>
    Array.from({ length: 61 }, (_, i): Reading => {
      const m = i * 5
      const t = m <= 60 ? 20 + m / 120 : Math.min(21, 20.5 + (m - 60) / 60)
      return [t0 + m * 60, t, 50, 21, 'turbo', m > 0 && m <= 60, 'heating']
    })
  assert.equal(heatPerDegree(cycle(0)), null)
  const seconds = heatPerDegree([...cycle(0), ...cycle(86400)])!
  assert.ok(Math.abs(seconds - 3600) < 1, String(seconds))
  const unfinished = cycle(172800).slice(0, 10)
  assert.equal(heatPerDegree([...cycle(0), ...cycle(86400), ...unfinished]), seconds)
})
test('a room well over its target says by how much', () => {
  const room = { mode: 'regular', tset: '21.5°C', temperature: '23.3°C', outputs: [], season: 'heating' }
  const text = (change: object) => stateLine({ ...room, ...change } as unknown as Room).text
  assert.equal(text({}), '2,0° por encima')
  assert.equal(text({ temperature: '22.1°C' }), 'A temperatura')
  assert.equal(text({ season: 'cooling' }), 'A temperatura')
  assert.equal(text({ temperature: '21.0°C' }), 'En espera')
})

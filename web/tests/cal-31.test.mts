import { test } from 'node:test'
import assert from 'node:assert/strict'
import { responses, responseSummary } from '../src/efficiency/response.ts'
import type { Reading } from '../src/lib/thermal.ts'

const start = new Date(2026, 1, 2, 8).getTime() / 1000

function heat(start: number, gain = 1): Reading[] {
  return Array.from({ length: 32 }, (_, i): Reading => {
    const minute = (i - 1) * 5
    const outputs = [minute >= 0 && minute < 45, minute >= 30 && minute < 75]
    const on = outputs.some(Boolean)
    const rise = gain * Math.max(0, Math.min(1, (minute - 15) / 60))
    const after = Math.max(0, Math.min(0.2, (minute - 75) / 75))
    const loss = Math.max(0, minute - 90) / 120
    return [
      start + minute * 60,
      18 + rise + after - loss,
      50,
      on ? 21 : 18,
      on ? 'regular' : 'eco',
      on,
      'heating',
    ]
  })
}

test('CAL-31 overlapping outputs produce one room response including lag, gain, coast and cooling', () => {
  const cycles = responses(heat(start), [
    [start - 1800, 7],
    [start + 120, 10],
  ])
  assert.equal(cycles.length, 1)
  const cycle = cycles[0]
  assert.equal(cycle.start, start)
  assert.equal(cycle.initial, 18)
  assert.equal(cycle.outside, 7)
  assert.equal(cycle.delay, 15)
  assert.equal(cycle.speed, 1)
  assert.equal(cycle.coast, 15)
  assert.ok(Math.abs(cycle.residual - 0.2) < 1e-8)
  assert.equal(cycle.loss, 0.5)
})

test('CAL-31 interrupted readings never turn fragments into complete cycles', () => {
  const rows = heat(start)
  const broken = rows.filter(([t]) => t <= start + 1200 || t >= start + 2400)
  assert.deepEqual(responses(broken, []), [])
  assert.deepEqual(responses(rows.slice(1), []), [])
  assert.deepEqual(responses(rows.slice(0, 17), []), [])
  const valid = heat(start + 86400)
  assert.deepEqual(responses([...broken, ...valid], []), responses(valid, []))
})

test('CAL-31 exclude cooling, missing readings, changed targets and insignificant gains', () => {
  const rows = heat(start)
  assert.deepEqual(
    responses(
      rows.map((r) => [...r.slice(0, 6), 'cooling'] as Reading),
      [],
    ),
    [],
  )
  for (const change of [{ 1: null }, { 3: 23 }, { 4: 'turbo' }, { 5: null }, { 6: 'cooling' }]) {
    const edited = heat(start)
    Object.assign(edited[8], change)
    assert.deepEqual(responses(edited, []), [])
  }
  assert.deepEqual(responses(heat(start, 0.1), []), [])
})

test('CAL-31 count local days and report time per degree for each room without weather', () => {
  const firstRoom = responses(
    [...heat(start), ...heat(start + 14400, 2), ...heat(start + 86400, 0.5)],
    [],
  )
  const secondRoom = responses(heat(start, 2), [[start - 3601, 4]])
  assert.equal(firstRoom[0].outside, null)
  assert.equal(secondRoom[0].outside, null)
  assert.deepEqual(responseSummary(firstRoom), {
    days: 2,
    minMinutes: 45,
    medianMinutes: 75,
    maxMinutes: 135,
  })
  assert.deepEqual(responseSummary(secondRoom), {
    days: 1,
    minMinutes: 45,
    medianMinutes: 45,
    maxMinutes: 45,
  })
  assert.deepEqual(responseSummary([]), {
    days: 0,
    minMinutes: null,
    medianMinutes: null,
    maxMinutes: null,
  })
})

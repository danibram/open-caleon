import { test } from 'node:test'
import assert from 'node:assert/strict'
import { learn, predict, assess } from '../src/efficiency/prediction.ts'
import type { Reading } from '../src/lib/thermal.ts'
const row = (ts: number, t: number, on = true): Reading => [ts, t, 50, 21, 'regular', on, 'heating']
test('match forecasts to heating cycles, skip gaps and use a median without weather', () => {
  const rows = [0, 1, 2, 3].flatMap((i) =>
    Array.from({ length: 13 }, (_, j) => row(i * 7200 + j * 300, 18 + (j / 12) * (i < 2 ? 1 : 2))),
  )
  const learned = learn(rows, [
    [0, 0],
    [7200, 1],
    [14400, 10],
    [21600, 11],
  ])
  assert.equal(learned.length, 4)
  assert.equal(predict(learned, 36000, 18, 20, [[36000, 0]])?.minutes, 120)
  assert.equal(predict(learned, 36000, 18, 20, [[36000, 11]])?.minutes, 60)
  assert.equal(predict(learned, 36000, 18, 20, [])?.minutes, 80)
  assert.equal(predict(learned.slice(0, 1), 36000, 18, 20, []), null)
  assert.equal(learn([row(0, 18), row(3600, 22)], []).length, 0)
})
test('evaluate only followed plans with a measurement at target time', () => {
  const p = { created: 1, room: 1, start: 3600, goal: 7200, target: 21, outside: 10 }
  const rows = [row(3540, 20, false), row(3600, 20), row(7200, 20.5)]
  assert.equal(assess(p, rows, 7200).error, -0.5)
  assert.equal(assess(p, rows, 7000).error, null)
  assert.equal(assess(p, rows.slice(1), 7200).error, null)
  assert.equal(assess(p, rows.slice(0, 2), 7200).error, null)
})

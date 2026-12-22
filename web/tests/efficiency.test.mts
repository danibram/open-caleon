import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  calendar,
  relay,
  roomsByTime,
  similar,
  nights,
  type Climate,
} from '../src/efficiency/stats.ts'
import { homeHeating, type Reading } from '../src/lib/thermal.ts'
import type { MetricPoint } from '../src/api/types.ts'

test('clip at both ends, count observed starts and ignore gaps and incomplete cycles', () => {
  const r = relay(
    [
      [0, 1],
      [60, 0],
      [120, 1],
      [180, 0],
      [240, 1],
      [840, 0],
      [900, 1],
      [960, 1],
    ],
    [30, 930],
  )
  assert.deepEqual([r.starts, r.mean, r.seconds, r.measured], [3, 60, 120, 300])
  assert.equal(
    relay(
      [
        [0, 1],
        [600, 0],
      ],
      [0, 600],
    ).seconds,
    null,
  )
})
test('overlapping rooms and observed overnight loss', () => {
  const start = new Date(2026, 1, 1, 1).getTime() / 1000
  const rows = Array.from({ length: 13 }, (_, i): Reading => [
    start + 300 * i,
    21 - i / 12,
    30,
    22,
    'regular',
    false,
    'heating',
  ])
  const range = [start, start + 3601] as const
  assert.equal(nights(rows, range), 1)
  assert.equal(nights(rows.slice(1), range), null)
  const hot = rows.map((r): Reading => [...r.slice(0, 5), true, 'heating'] as Reading)
  const data = { 0: rows, 1: hot, 2: hot }
  assert.equal(roomsByTime([{ id: 0 }, { id: 1 }], data, range)[0].id, 1)
  assert.equal(homeHeating(data).active, 3600)
})
test('similar days require coverage and exclude today and large climate differences', () => {
  const now = new Date(2026, 1, 5, 12)
  const start = new Date(2026, 1, 1).getTime() / 1000
  const points = Array.from({ length: 4 * 288 + 1 }, (_, i): MetricPoint => [start + 300 * i, 0])
  const climate: Climate = Array.from({ length: 96 }, (_, i) => [
    start + i * 3600,
    [8, 9, 14, 9.5][Math.floor(i / 24)],
  ])
  const days = calendar(points, climate, now)
  assert.equal(similar(days, 26)?.outside, 9.5)
  assert.equal(similar(days, 27), null)
  assert.equal(similar(days, 29), null)
  assert.equal(similar(calendar([], climate, now), 26), null)
})

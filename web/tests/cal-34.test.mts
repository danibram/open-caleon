import assert from 'node:assert/strict'
import { test } from 'node:test'
import { responses } from '../src/efficiency/response.ts'
import { assessTrials, walkForward, timingCheck, type Trial } from '../src/efficiency/outcomes.ts'
import type { Reading } from '../src/lib/thermal.ts'

process.env.TZ = 'Europe/Madrid'
const at = (day: number, hour: number, month = 1) =>
  new Date(2026, month - 1, day, hour).getTime() / 1000
const week = (start: number, end: number) =>
  Array.from({ length: 7 }, () =>
    Array.from({ length: 48 }, (_, slot) => (slot >= start && slot < end ? 'regular' : 'off')),
  )
const proposal: Trial = {
  created: at(1, 0),
  days: [0, 1, 2, 3, 4, 5, 6],
  enter: 18,
  leave: 20,
  target: 21,
  start: 16,
  end: 20,
  expected: 9,
  count: 10,
  original: week(17, 20),
  draft: week(16, 20),
}
function samples(from: number, until: number, temp = 21): Reading[] {
  return Array.from({ length: (until - from) / 300 }, (_, i) => [
    from + i * 300,
    temp,
    50,
    21,
    'regular',
    false,
    'heating',
  ])
}

test('CAL-34 daily forecasts use only days before each entry', () => {
  const entries = Array.from({ length: 10 }, (_, i) => at(i + 1, 9))
  const rows = entries.flatMap((entry, i) => samples(entry - 3600, entry + 3600, 17 + i))
  const predict = (history: Reading[]) => history.at(-1)?.[1] ?? null
  const baseline = walkForward(entries, rows, predict)
  assert.deepEqual(baseline, [null, 17, 18, 19, 20, 21, 22, 23, 24, 25])
  for (const row of rows) if (row[0] >= at(8, 0)) row[1] = 15
  const rerun = walkForward(entries, rows, predict)
  assert.deepEqual(rerun.slice(0, 7), baseline.slice(0, 7))
  assert.equal(rerun[9], 15)
})

test('CAL-34 only followed days contribute to measured comfort', () => {
  const first = samples(at(1, 8), at(1, 10))
  first[12][1] = 20
  first[13][1] = 20.5
  first[20][1] = 22
  const manual = samples(at(2, 8), at(2, 10))
  manual[3][4] = 'off'
  const incomplete = samples(at(3, 8), at(3, 10))
  incomplete.splice(17, 3)
  const rows = [...first, ...manual, ...incomplete, ...samples(at(5, 8), at(5, 10))]
  const outcomes = assessTrials([proposal], rows, at(5, 9))
  assert.deepEqual(
    outcomes.map((o) => o.status),
    ['missing', 'missing', 'changed', 'followed'],
  )
  assert.deepEqual(
    outcomes.map((o) => o.error),
    [null, null, null, -1],
  )
  assert.equal(outcomes[0].coverage, 0)
  assert.ok(outcomes[1].coverage > 0 && outcomes[1].coverage < 1)
  assert.ok(outcomes.slice(0, 3).every((o) => o.delay === null && o.comfort === null))
  assert.equal(outcomes[3].entry, at(1, 9))
  assert.equal(outcomes[3].delay, 10)
  assert.equal(outcomes[3].comfort, 50 / 60)
  assert.equal(outcomes[3].coverage, 1)
  assert.equal(outcomes[3].trial.expected, 9)
})

test('CAL-34 reject manual setpoint changes, cooling and missing temperatures', () => {
  const rows = samples(at(1, 8), at(1, 10))
  const result = () => assessTrials([proposal], rows, at(1, 10))[0]
  rows[14][3] = 19
  assert.equal(result().status, 'changed')
  rows[14][3] = 21
  rows[16][6] = 'cooling'
  assert.equal(result().status, 'changed')
  rows[16][6] = 'heating'
  rows[12][1] = null
  assert.equal(result().status, 'missing')
})

test('CAL-34 select the last relevant proposal and exclude partial first days', () => {
  const next = { ...proposal, created: at(1, 9), target: 22 }
  const rows = samples(at(2, 8), at(2, 10))
  assert.deepEqual(assessTrials([next], rows, at(1, 11)), [])
  const outcomes = assessTrials([next, proposal], rows, at(2, 10))
  assert.equal(outcomes.filter((o) => o.entry === at(2, 9)).length, 1)
  assert.equal(outcomes[0].trial.target, 22)
})

test('CAL-34 measure actual elapsed comfort on spring and autumn weekends', () => {
  for (const [day, month, hours] of [
    [29, 3, 3],
    [25, 10, 5],
  ]) {
    const entry = at(day, 0, month)
    const leave = at(day, 4, month)
    const draft = week(0, 8)
    draft[5][47] = 'regular'
    const trial = {
      ...proposal,
      days: [6],
      enter: 0,
      leave: 8,
      start: -1,
      end: 8,
      created: at(day - 1, 22, month),
      original: draft,
      draft,
    }
    const rows = samples(entry - 1800, leave)
    for (const row of rows) if (row[0] < entry + 3600) row[1] = 19
    const [outcome] = assessTrials([trial], rows, leave)
    assert.equal(outcome.entry, entry)
    assert.equal(outcome.status, 'followed')
    assert.equal(outcome.delay, 60)
    assert.equal(outcome.comfort, (hours - 1) / hours)
  }
})

test('CAL-34 validate an overnight schedule ending early and continued comfort after shutdown', () => {
  const draft = week(42, 48)
  draft[4][0] = 'regular'
  const trial = {
    ...proposal,
    days: [3],
    enter: 44,
    leave: 2,
    start: 42,
    end: 49,
    draft,
    original: draft,
  }
  const rows = samples(at(1, 21), at(2, 1))
  for (const row of rows)
    if (row[0] >= at(2, 1) - 1800) {
      row[1] = 20
      row[3] = null
      row[4] = 'off'
    }
  assert.equal(assessTrials([trial], rows, at(2, 0)).length, 0)
  const [outcome] = assessTrials([trial], rows, at(2, 1))
  assert.equal(outcome.status, 'followed')
  assert.equal(outcome.comfort, 5 / 6)
})

test('CAL-34 a delayed start counts only if the previous start was actually delayed', () => {
  const trial = { ...proposal, original: week(15, 20) }
  const rows = samples(at(1, 8) - 1800, at(1, 10))
  const result = () => assessTrials([trial], rows, at(1, 10))[0]
  assert.equal(result().status, 'changed')
  for (const row of rows.slice(0, 6)) {
    row[3] = null
    row[4] = 'off'
  }
  assert.equal(result().status, 'followed')
  rows.splice(0, 6)
  assert.equal(result().status, 'missing')
})

test('CAL-34 skip a nonexistent clock time instead of recording a different arrival', () => {
  const draft = week(2, 8)
  const trial = {
    ...proposal,
    days: [6],
    enter: 4,
    leave: 8,
    start: 2,
    end: 8,
    draft,
    created: at(29, 0, 3),
    original: draft,
  }
  const rows = samples(at(29, 1, 3), at(29, 4, 3))
  assert.deepEqual(assessTrials([trial], rows, at(29, 4, 3)), [])
})

test('CAL-34 checks historical half-degree warm-up times without learning from that day', () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    Array.from({ length: 22 }, (_, j): Reading => {
      const mins = (j - 1) * 5
      const on = mins >= 0 && mins < 75
      return [
        at(i + 1, 7) + mins * 60,
        19 + Math.max(0, Math.min(1, (mins - 15) / 60)),
        50,
        on ? 21 : 18,
        on ? 'regular' : 'eco',
        on,
        'heating',
      ]
    }),
  ).flat()
  const check = timingCheck(rows, responses(rows, []))
  assert.equal(check?.count, 5)
  assert.equal(check?.error, 0)
  assert.ok(check!.simpleError > 0)
  const changed = rows.map((r): Reading =>
    r[0] < at(10, 0) ? r : ([r[0], 19 + (r[1]! - 19) * 0.6, ...r.slice(2)] as Reading),
  )
  const result = timingCheck(changed, responses(changed, []))
  assert.equal(result?.count, 5)
  assert.ok(result!.error > 0)
  assert.equal(timingCheck(rows.slice(0, 10), []), null)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { optimize } from '../src/efficiency/optimizer.ts'
import type { Cycle } from '../src/efficiency/response.ts'

const durations = [48, 50, 59, 61, 65, 68, 72, 80, 89, 101]
const profiles = durations.map((minutes, i): Cycle => ({
  start: new Date(2026, 1, i + 1, 7).getTime() / 1000,
  initial: 20,
  outside: 8,
  delay: 0,
  speed: 60 / minutes,
  residual: 0,
  coast: 0,
  loss: 0,
}))
const usage = { days: [0, 1, 2, 3, 4], enter: 18, leave: 34, mode: 'regular', advance: 6 }
const temps = { regular: 21, eco: 18 }
const week = (start: number) =>
  Array.from({ length: 7 }, () =>
    Array.from({ length: 48 }, (_, i) => (i >= start && i < 34 ? 'regular' : 'off')),
  )
test('CAL-32 chooses the latest half hour reaching the target in nine days without losing comfort', () => {
  for (const old of [14, 15, 16]) {
    const original = week(old)
    const result = optimize(original, temps, usage, profiles)
    assert.equal(result.kind, old === 15 ? 'keep' : 'change')
    if (result.kind === 'change') {
      assert.equal(result.start, 15)
      assert.equal(result.end, 34)
      assert.equal(result.expected, 9)
      assert.equal(result.count, 10)
      assert.deepEqual(result.draft[0], week(15)[0])
      assert.deepEqual(result.draft.slice(5), original.slice(5))
    }
    assert.deepEqual(original, week(old))
  }
})
test('CAL-32 abstains with sparse, duplicated, uncertain or protected history', () => {
  for (const cases of [profiles.slice(0, 2), Array(10).fill(profiles[0])]) {
    assert.equal(optimize(week(14), temps, usage, cases).kind, 'missing')
  }
  assert.equal(optimize(week(48), temps, { ...usage, advance: 0 }, profiles).kind, 'limited')
  assert.notEqual(
    optimize(
      week(14),
      temps,
      usage,
      profiles.map((c, i) => ({ ...c, delay: i < 5 ? 0 : 170 })),
    ).kind,
    'change',
  )
})
test('CAL-32 never trades a colder stay for a shorter schedule', () => {
  const slow = profiles.map((p, i) => (i === 9 ? { ...p, delay: 105, speed: 5 } : p))
  const plan = optimize(week(14), temps, usage, slow)
  if (plan.kind === 'change') assert.ok(plan.start <= 14)
  const coast = profiles.map((p) => ({ ...p, coast: 30, residual: 0.2, loss: 0.4 }))
  const early = optimize(week(14), temps, usage, coast)
  assert.equal(early.kind, 'change')
  if (early.kind === 'change') assert.equal(early.end, 33)
})
test('CAL-32 spans Sunday and Monday without changing other days or earlier periods', () => {
  const periods = profiles.map((p, i) => ({
    ...p,
    start: new Date(2026, 1, i + 1, 22).getTime() / 1000,
  }))
  const original = week(48)
  original[6][8] = 'eco'
  const plan = optimize(original, temps, { ...usage, days: [6], enter: 47, leave: 4 }, periods)
  assert.equal(plan.kind, 'change')
  if (plan.kind === 'change') {
    assert.equal(plan.draft[6][8], 'eco')
    assert.equal(plan.draft[6][44], 'regular')
    assert.deepEqual(plan.draft[0].slice(0, 5), ['regular', 'regular', 'regular', 'regular', 'off'])
    assert.deepEqual(plan.draft.slice(1, 6), original.slice(1, 6))
  }
})
test('CAL-32 keeps an earlier finish if extending it adds heat without improving comfort', () => {
  const old = week(15)
  for (const row of old) row[33] = 'off'
  const same = profiles.map((p) => ({ ...p, speed: 1, loss: 0.25 }))
  assert.equal(optimize(old, temps, usage, same).kind, 'keep')
  const enough = profiles.map((p) => ({ ...p, initial: 21.1, loss: null }))
  assert.equal(optimize(week(48), temps, usage, enough).kind, 'missing')
})

test('CAL-32 checks cold mornings before delaying an otherwise reliable start', () => {
  const cold = profiles.flatMap((p, i) =>
    [0, 1].map((j) => ({
      ...p,
      start: new Date(2026, 1, i * 2 + j + 1, 7).getTime() / 1000,
      outside: i === 9 || i === 8 ? 0 : 10,
    })),
  )
  const plan = optimize(week(14), temps, usage, cold)
  assert.equal(plan.kind, 'keep')
})

test('CAL-32 leaves incompatible days untouched', () => {
  const original = week(14)
  original[3][16] = 'turbo'
  assert.equal(optimize(original, { ...temps, turbo: 23 }, usage, profiles).kind, 'conflict')
  assert.equal(original[3][16], 'turbo')
})

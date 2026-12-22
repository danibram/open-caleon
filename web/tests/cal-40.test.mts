import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recommend } from '../src/efficiency/recommend.ts'

const temps = { regular: 21.5, turbo: 22.5 }
function fixture(n = 8) {
  const observations = Array.from({ length: n }, (_, i) => ({
    date: i * 86400,
    initial: 22.6,
    minimum: 22.4,
    mean: 23.1,
    final: 23.6,
    above: 2400,
    below: 0,
    hotAfterHeat: 1900,
    outdoor: i < 4 ? 3 : 12,
    timeToMinimum: 0,
    beforeIdle: true,
    first: { offset: 600, loss: null, temperature: 22.5 },
    slots: Array.from({ length: 5 }, (_, k) => ({
      temperature: k === 4 ? 23.6 : 22.6,
      preceding: 0,
      active: k === 1 ? 1500 : 0,
      exclusive: 0,
    })),
  }))
  return {
    start: 17,
    length: 5,
    days: [1],
    before: 'regular',
    after: 'regular',
    target: 22.5,
    coast: [],
    observations,
  }
}
function late(r) {
  for (const d of r.observations.slice(0, 4))
    Object.assign(d, {
      initial: 21.8,
      minimum: 21.8,
      timeToMinimum: 2400,
      below: 2400,
      first: { offset: 60, loss: null, temperature: 21.8 },
    })
  return r
}
test('CAL-40 shifts cold starts only with room to move and a warm idle tail', () => {
  const r = late(fixture())
  const get = () => recommend([r], temps).periods[0]
  assert.equal(get().action, 'shift')
  assert.equal(get().climate.cold.late, 4)
  assert.equal(get().climate.mild.late, 0)
  r.observations[0].slots.at(-1).active = 120
  assert.equal(get().action, 'advance')
  for (const d of r.observations) d.beforeIdle = false
  assert.equal(get().action, 'cold')
})
test('CAL-40 guards the shared target across all periods', () => {
  const r = fixture()
  assert.equal(recommend([r, fixture()], temps).lowerTo, 22)
  assert.equal(recommend([r, late(fixture())], temps).lowerTo, null)
  assert.equal(recommend([r, fixture(4)], temps).lowerTo, null)
  assert.equal(recommend([r], { ...temps, regular: 22 }).lowerTo, null)
  r.observations[0].minimum = 22.1
  assert.equal(recommend([r], temps).lowerTo, null)
})
test('CAL-40 does not credit idle heat or invent missing climate comparisons', () => {
  const r = fixture()
  for (const d of r.observations)
    Object.assign(d, {
      first: null,
      hotAfterHeat: 0,
      outdoor: null,
      slots: d.slots.map((s) => ({ ...s, active: 0 })),
    })
  const result = recommend([r], temps)
  assert.equal(result.lowerTo, null)
  assert.equal(result.periods[0].action, 'idle')
  assert.equal(result.periods[0].climate, null)
  assert.equal(recommend([fixture(4)], temps).periods[0].action, 'insufficient')
})
test('CAL-40 prefers an evidenced time cut over a room-wide change and protects the cold floor', () => {
  const r = fixture()
  for (const d of r.observations) {
    d.first.loss = 0.1
    Object.assign(d.slots[0], { active: 1200, exclusive: 1200 })
  }
  const result = recommend([r], temps)
  assert.equal(result.periods[0].action, 'delay')
  assert.equal(result.lowerTo, null)
  r.observations[0].below = 60
  assert.equal(recommend([r], temps).periods[0].action, 'cold')
})
test('CAL-40 requires recurring heat across distinct dates, not two periods on one day', () => {
  const r = fixture()
  for (const d of r.observations) d.date = 0
  assert.equal(recommend([r, r], temps).lowerTo, null)
  const s = fixture()
  for (const d of s.observations.slice(1)) d.hotAfterHeat = 0
  assert.equal(recommend([s, fixture()], temps).lowerTo, null)
})

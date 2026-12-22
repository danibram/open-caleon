import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareTrim, suggestion } from '../src/efficiency/trim.ts'
function sample() {
  const observations = Array.from({ length: 6 }, (_, date) => ({
    date,
    initial: 22.6,
    minimum: 22.4,
    below: 0,
    above: 0,
    estimated: false,
    first: { offset: 600, temperature: 22.5, loss: 0.3 },
    slots: [1200, 1800, 1800, 600].map((active) => ({
      temperature: 22.7,
      preceding: 3000,
      active,
      exclusive: active / 2,
    })),
  }))
  return {
    observations,
    days: [1],
    start: 46,
    length: 4,
    target: 22.5,
    before: 'regular',
    after: 'regular',
    coast: [-0.1, 0, 0.1, 0.2, 0.3],
  }
}
test('CAL-36 compares both edges across midnight without changing evidence', () => {
  const r = sample(),
    copy = structuredClone(r)
  const base = compareTrim(r, 0, 4)
  assert.equal(base.active, 0)
  const both = compareTrim(r, 1, 3)
  assert.deepEqual(
    [both.active, both.exclusive, both.affected, both.atCut, both.atRisk],
    [10800, 5400, 6, 22.7, 0],
  )
  assert.deepEqual(r, copy)
  for (const [start, end] of [
    [-1, 4],
    [0, 5],
    [2, 1],
    [0.5, 2],
  ])
    assert.throws(() => compareTrim(r, start, end), RangeError)
})
test('CAL-36 removal counts each slot once and separates unknown risk', () => {
  const r = sample()
  r.observations[0].first.loss = null
  r.observations[1].slots[2].exclusive = null
  const x = compareTrim(r, 0, 0)
  assert.deepEqual(
    [x.active, x.exclusive, x.delayed, x.atRisk, x.unknown, x.atCut],
    [32400, null, 6, 5, 1, null],
  )
  assert.deepEqual(x, compareTrim(r, 4, 4))
})
test('CAL-36 suggests a single cautious trial with evidence at the cut', () => {
  const r = sample()
  assert.equal(suggestion(r), 'finish')
  r.coast = []
  assert.equal(suggestion(r), 'delay')
  r.observations[1].first.loss = null
  assert.equal(suggestion(r), 'keep')
  r.observations[0].below = 60
  assert.equal(suggestion(r), 'cold')
  r.observations.length = 4
  assert.equal(suggestion(r), 'insufficient')
})
test('CAL-36 no exclusive demand, no activity and short heating never justify a cut', () => {
  const r = sample()
  for (const d of r.observations) for (const slot of d.slots) slot.exclusive = 0
  assert.equal(suggestion(r), 'keep')
  for (const d of r.observations) {
    d.slots[3].exclusive = 60
    d.slots[3].preceding = 100
  }
  assert.equal(suggestion(r), 'keep')
  for (const d of r.observations) {
    d.first = null
    d.slots.forEach((s) => (s.active = s.exclusive = 0))
  }
  assert.equal(suggestion(r), 'idle')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comfortBlocks, comfortReports } from '../src/efficiency/comfort.ts'
process.env.TZ = 'Europe/Madrid'
const week = () => Array.from({ length: 7 }, () => Array(48).fill('regular'))
const start = new Date(2026, 0, 6, 16, 30).getTime() / 1000
function fixture() {
  const plan = week()
  plan[1].fill('turbo', 33, 35)
  const rooms = [8, 42].map((id) => ({
    id,
    season: 'heating',
    week: plan,
    outputs: id === 8 ? [{ label: 'B' }, { label: 'C' }] : [],
  }))
  const data = { 8: [], 42: [] },
    metrics = { 'Salidas · Demanda de energía': [], 'Salidas · B': [], 'Salidas · C': [] }
  for (let i = 0; i <= 120; i++) {
    const t = start + i * 60
    data[8].push([t, i < 10 ? 21.9 : 23.1, null, 22.5, 'turbo', i < 40, 'heating'])
    data[42].push([t, 22, null, 22.5, 'turbo', i < 10, 'heating'])
    for (const [key, arr] of Object.entries(metrics))
      arr.push([t, Number(key.endsWith('ía') || i < 40)])
  }
  const get = () =>
    comfortReports({ rooms, mode_temps: { 8: { turbo: 22.5 } } }, data, metrics, start + 3600)[8][0]
      ?.observations
  return { get, rooms, data, metrics }
}
test('CAL-35 crosses Sunday and groups equal spans only', () => {
  const plan = week()
  for (const d of [0, 6]) {
    plan[d].fill('turbo', 45)
    plan[(d + 1) % 7].fill('turbo', 0, 4)
  }
  plan[2].fill('turbo', 15, 17)
  assert.deepEqual(
    comfortBlocks(plan).map((b) => [b.start, b.length, b.days]),
    [
      [15, 2, [2]],
      [45, 7, [0, 6]],
    ],
  )
  assert.deepEqual(comfortBlocks(plan.map((d) => d.fill('turbo'))), [])
})
test('CAL-35 counts overlapping rooms and valves once and clips the hour', () => {
  const { get, metrics, data } = fixture()
  const day = get()[0]
  assert.deepEqual(
    day.slots.map((s) => [s.active, s.exclusive]),
    [
      [1800, 1200],
      [600, 600],
    ],
  )
  assert.deepEqual([day.below, day.above, day.initial, day.minimum], [600, 3000, 21.9, 21.9])
  data[42][11][5] = null
  assert.equal(get()[0].slots[0].exclusive, null)
  delete metrics['Salidas · Demanda de energía']
  assert.equal(get()[0].slots[1].exclusive, null)
})
test('CAL-35 refuses interrupted sessions, gaps, change of mode, cooling and holidays', () => {
  for (const edit of [
    (f) => f.data[8].splice(12, 6),
    (f) => (f.data[8][17][4] = 'off'),
    (f) => (f.data[8][17][3] = 22),
    (f) => (f.data[8][17][6] = 'cooling'),
    (f) => f.data[8].splice(59),
    (f) => (f.rooms[0].vacation = 'yes'),
  ]) {
    const f = fixture()
    edit(f)
    assert.equal(f.get()?.length ?? 0, 0)
  }
})
test('CAL-35 reconstructs only corroborated outputs, with bounded gaps', () => {
  const { get, data, metrics } = fixture()
  for (const r of data[8].slice(0, 60)) r.splice(5, 2, null, null)
  assert.equal(get().length, 0)
  data[8][100][5] = true
  metrics['Salidas · B'][100][1] = 1
  metrics['Salidas · B'].splice(1, 3)
  assert.equal(get()[0].estimated, true)
  assert.equal(data[8][0][5], null)
  data[8][65][5] = true
  assert.equal(get().length, 0)
  data[8][65][5] = false
  metrics['Salidas · B'].splice(1, 1)
  assert.equal(get().length, 0)
})
test('CAL-35 a complete overnight Sunday and a missing spring hour', () => {
  for (const season of [false, true]) {
    const t = new Date(2026, 2, season ? 28 : 22, 23).getTime() / 1000
    const plan = week()
    const index = season ? 5 : 6
    plan[index].fill('turbo', 46)
    plan[(index + 1) % 7].fill('turbo', 0, 8)
    const room = { id: 3, season: 'heating', week: plan, outputs: [] }
    const rows = Array.from({ length: 301 }, (_, i) => [
      t + i * 60,
      22,
      null,
      22,
      'turbo',
      false,
      'heating',
    ])
    const block = comfortReports(
      { rooms: [room], mode_temps: { 3: { turbo: 22 } } },
      { 3: rows },
      {},
      t + 18000,
    )[3][0]
    assert.equal(block.observations.length, season ? 0 : 1)
    if (!season) assert.equal(block.observations[0].slots.length, 10)
  }
})

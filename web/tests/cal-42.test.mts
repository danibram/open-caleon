import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { snapshot, preview } from '../demo-snapshot.mjs'
import { comfortReports, outdoorObservations } from '../src/efficiency/comfort.ts'
import { recommend } from '../src/efficiency/recommend.ts'

const t = new Date(2026, 11, 7, 9).getTime() / 1000
const week = Array.from({ length: 7 }, () => Array(48).fill('regular').fill('turbo', 18, 22))
const room = { id: 1, name: 'Sala', season: 'heating', week, outputs: [] }
const temps = { turbo: 22.5, regular: 21.5 }
const state = { device: 'private-id', rooms: [room], mode_temps: { 1: temps }, updated: t + 7200 }
const history = { 1: [] }
const weather = []
for (let day = 9; day >= 0; day--) {
  const start = t - 86400 * day
  for (let h = 2; h >= 0; h--)
    weather.push({
      sample: { ts: start - h * 3600, temperature_c: day < 5 ? 2 : 11 },
      source: { kind: 'observation', station_id: 'private-site', coordinates: [40, 0] },
    })
  for (let m = -31; m <= 120; m++)
    history[1].push([
      start + m * 60,
      m < 40 ? 21.7 : 23.1,
      null,
      m < 0 ? 21.5 : 22.5,
      m < 0 ? 'regular' : 'turbo',
      m >= 0 && m < 55,
      'heating',
    ])
}
test('CAL-42 reproduces app advice without exposing location or raw history', () => {
  const full = comfortReports(state, history, {}, state.updated, outdoorObservations(weather))
  const serialized = JSON.stringify(snapshot(state, history, {}, weather))
  assert.doesNotMatch(serialized, /private-|coordinates|station_id|temperature_c|history|outputs/)
  const demo = recommend(JSON.parse(serialized).reports[1], temps)
  assert.deepEqual(demo, recommend(full[1], temps))
  assert.equal(demo.periods[0].action, 'shift')
  assert.equal(demo.periods[0].climate.cold.outdoor, 2)
  const offline = recommend(snapshot(state, history, {}).reports[1], temps)
  assert.equal(offline.periods[0].climate, null)
  assert.equal(offline.periods[0].action, 'shift')
})
test('CAL-42 rejects writes and raw API paths including weather', async (t) => {
  const server = preview(snapshot(state, history, {}, weather), [])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  assert.equal((await (await fetch(url + '/report.json')).json()).state.read_only, true)
  for (const path of ['/weather.json', '/api/weather/history', '/api/state', '/history.json'])
    assert.equal((await fetch(url + path)).status, 404)
  for (const method of ['POST', 'PATCH', 'DELETE', 'PUT'])
    assert.equal((await fetch(url + '/report.json', { method })).status, 405)
})

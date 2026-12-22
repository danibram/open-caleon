import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { preview, snapshot } from '../demo-snapshot.mjs'
const state = {
  device: 'private-device',
  nabto: 'private-server',
  updated: 1700000000,
  rooms: [
    { name: 'Taller', id: 10, outputs: [], season: 'heating', vacation: 'private-date' },
    { type: 'outdoor', id: 2 },
  ],
  mode_temps: { 10: { turbo: 22 } },
}
test('CAL-38 isolated report excludes device metadata and raw readings', () => {
  const report = snapshot(state, { 10: [[1699999980, 22, 47, 22, 'turbo', false, 'heating']] }, {})
  assert.doesNotMatch(JSON.stringify(report), /private|1699999980/)
  assert.equal(report.state.rooms.length, 1)
  assert.equal(report.state.read_only, true)
  assert.deepEqual(report.reports[10], [])
  assert.throws(() => snapshot({}, {}, {}))
})
test('CAL-38 local server exposes only bundled assets and the read-only report', async (t) => {
  const server = preview(snapshot(state, {}, {}), [['/demo-snapshot.html', 'preview']])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  assert.equal(await (await fetch(url)).text(), 'preview')
  const response = await fetch(url + '/report.json')
  assert.equal((await response.json()).state.read_only, true)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    assert.equal((await fetch(url + '/report.json', { method })).status, 405)
  for (const path of [
    '/state.json',
    '/api/state',
    '/history.json',
    '/api/timer/10',
    '/metrics.json',
  ])
    assert.equal((await fetch(url + path)).status, 404)
})

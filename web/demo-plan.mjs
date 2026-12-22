import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

process.env.VITE_MOCK = '1'
process.env.CALEON_WEATHER_API = ''
const state = JSON.parse(readFileSync(new URL('./src/mocks/state.json', import.meta.url)))
const modes = ['off', 'regular', 'eco', 'turbo']
const profiles = [
  { name: 'Salón', id: 0, start: 16 },
  { name: 'Dormitorio', id: 1, start: 14 },
  { name: 'Cocina', id: 2, start: 15 },
  { name: 'Estudio', id: 7, start: 14 },
]
state.device = 'demo-plan'
state.read_only = true
state.rooms = profiles.map(({ id, start, name }, i) => {
  const room = state.rooms[i % 3]
  state.mode_temps[id] = { regular: 21, eco: 19, turbo: 22 }
  const week = Array.from({ length: 7 }, () =>
    Array.from({ length: 48 }, (_, k) => (k >= start && k < 34 ? 'regular' : 'off')),
  )
  const outputs = id === 7 ? [{ zone: 'E', label: '116.E Zona E', on: false }] : room.outputs
  return {
    ...room,
    id,
    name,
    outputs,
    week,
    type: id === 7 ? 'room04' : room.type,
    season: 'heating',
    vacation: '',
  }
})
const now = () => Math.floor(Date.now() / 1000)
function sample(t, room) {
  const when = new Date(t * 1000)
  const minutes = when.getHours() * 60 + when.getMinutes()
  const slot = Math.floor(minutes / 30)
  const mode = room.week[0][slot]
  const offset = minutes - profiles.find((p) => p.id === room.id).start * 30
  const length = [55, 60, 65, 65, 70, 70, 75, 75, 80, 95][when.getDate() % 10]
  const since = offset - length
  let temp = 20
  if (offset >= 0) {
    if (since <= 0) temp += Math.max(0, offset - 10) / (length - 10)
    else if (since < 120) temp += 1 + Math.min(since, 10) * 0.01 - Math.max(0, since - 10) * 0.002
    else temp += 0.88 * Math.max(0, 1 - (since - 120) / 720)
  }
  return [
    t,
    Math.round(temp * 100) / 100,
    46,
    mode === 'regular' ? 21 : null,
    mode,
    offset >= 0 && since < 0,
    'heating',
  ]
}
const example = { days: [0, 1, 2, 3, 4], enter: 18, leave: 34, mode: 'regular', advance: 6 }
const plugin = {
  name: 'plan-example',
  enforce: 'pre',
  transformIndexHtml(html) {
    const script = `if(!localStorage.getItem('demo.plan.ready')){
 for(const id of [0,1,2,7])localStorage.setItem('caleon.usage.1.demo-plan.'+id,JSON.stringify(${JSON.stringify(example)}))
 localStorage.setItem('demo.plan.ready','1')
 }`
    return html
      .replace('</head>', '<script>' + script + '</script></head>')
      .replace(
        '<body>',
        '<body><div style="background:#fff0cd;color:#653c0a;text-align:center;padding:6px;font:13px system-ui">Demo · Datos ficticios · Solo lectura</div>',
      )
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url, 'http://localhost')
      if (!url.pathname.startsWith('/api/')) return next()
      const t = now()
      const last = t - (t % 300)
      const hours = Math.min(720, Number(url.searchParams.get('hours') || 24))
      const stamps = Array.from(
        { length: Math.floor(hours * 12) + 1 },
        (_, i) => last - i * 300,
      ).reverse()
      let data
      const timer = url.pathname.match(/^\/api\/rooms\/(\d+)\/timer$/)
      if (req.method !== 'GET') {
        res.statusCode = 403
        data = { error: 'Demo de solo lectura' }
      } else if (timer)
        data = { days: state.rooms.find((r) => r.id === Number(timer[1]))?.week, modes }
      else if (url.pathname === '/api/state') {
        state.updated = t
        state.history_since = t - 31 * 86400
        for (const room of state.rooms) {
          const [, temp, , target, mode, on] = sample(last, room)
          Object.assign(room, {
            temperature: temp + '°C',
            mode,
            tset: target === null ? '--' : target + '°C',
          })
          for (const output of room.outputs) output.on = on
        }
        data = state
      } else if (url.pathname === '/api/history') {
        data = Object.fromEntries(
          state.rooms.map((room) => [
            room.id,
            stamps
              .filter((ts) => room.id !== 1 || ts > last - 2 * 86400)
              .map((ts) => sample(ts, room).slice(0, url.searchParams.has('activity') ? 7 : 5)),
          ]),
        )
      } else if (url.pathname === '/api/metrics') {
        data = Object.fromEntries(
          state.rooms.flatMap((r) =>
            r.outputs.map((o) => [
              'Salidas · ' + o.label,
              stamps.map((ts) => [ts, Number(sample(ts, r)[5])]),
            ]),
          ),
        )
        for (const label of ['116.A Bomba circuito', '116.J Demanda de energía'])
          data['Salidas · ' + label] = stamps.map((ts) => [
            ts,
            Number(state.rooms.some((r) => sample(ts, r)[5])),
          ])
      } else if (url.pathname === '/api/weather/history')
        data = stamps
          .filter((ts) => ts % 3600 === 0)
          .map((ts) => ({ sample: { ts, temperature_c: 7 + Math.sin(ts / 86400) } }))
      else return next()
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(data))
    })
  },
}
const server = await createServer({
  plugins: [plugin],
  server: { host: '127.0.0.1', port: 5175, strictPort: true },
})
await server.listen()
server.printUrls()

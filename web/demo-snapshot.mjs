import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { comfortReports, outdoorObservations } from './src/efficiency/comfort.ts'

export function snapshot(state, history, metrics, weather = []) {
  if (!state.updated) throw Error('Falta la fecha de la copia')
  const reports = comfortReports(
    state,
    history,
    metrics,
    state.updated,
    outdoorObservations(weather),
  )
  const rooms = state.rooms
    .filter((r) => r.type !== 'outdoor')
    .map(({ id, type, name, week, season, vacation }) => ({
      id,
      type,
      name,
      week,
      season,
      vacation: !!vacation,
    }))
  return {
    state: { rooms, read_only: true, updated: state.updated, mode_temps: state.mode_temps },
    reports,
  }
}

export function preview(report, assets) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
  }
  const files = new Map(assets)
  files.set('/report.json', JSON.stringify(report))
  const server = createServer((req, res) => {
    const fail = (status) => {
      res.writeHead(status)
      res.end()
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    )
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    if (
      req.headers.host !== '127.0.0.1:' + server.address().port ||
      (req.headers['sec-fetch-site'] === 'cross-site' &&
        req.headers['sec-fetch-mode'] !== 'navigate')
    )
      return fail(403)
    if (req.method !== 'GET') return fail(405)
    const path = req.url === '/' ? '/demo-snapshot.html' : req.url
    if (!files.has(path) || !mime[extname(path)]) return fail(404)
    res.writeHead(200, { 'Content-Type': mime[extname(path)] })
    res.end(files.get(path))
  })
  return server
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (!dir) throw Error('Indica el directorio con state.json, history.json y metrics.json')
  const read = (name) => JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'))
  const report = snapshot(
    read('state'),
    read('history'),
    read('metrics'),
    existsSync(join(dir, 'weather.json')) ? read('weather') : [],
  )
  report.label = process.argv[3]
  const { build } = await import('vite')
  const result = await build({
    logLevel: 'error',
    build: { write: false, rollupOptions: { input: 'demo-snapshot.html' } },
  })
  const files = result.output.map((file) => [
    '/' + file.fileName,
    file.type === 'chunk' ? file.code : file.source,
  ])
  files.push(['/favicon.svg', readFileSync('public/favicon.svg')])
  const port = Number(process.env.CALEON_DEMO_PORT ?? 5177)
  preview(report, files).listen(port, '127.0.0.1', () =>
    console.log('http://127.0.0.1:' + port + '/'),
  )
}

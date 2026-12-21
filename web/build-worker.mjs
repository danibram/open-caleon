import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

const files = [
  'index.html',
  'manifest.webmanifest',
  'favicon.svg',
  'caleon-192.png',
  'caleon-512.png',
  ...readdirSync('dist/assets')
    .sort()
    .map((file) => 'assets/' + file),
]
const hash = createHash('sha256')
const worker = readFileSync('worker.js', 'utf8')
hash.update(worker)
for (const file of files) hash.update(file).update(readFileSync('dist/' + file))
const cache = 'opencaleon-' + hash.digest('hex').slice(0, 16)
writeFileSync(
  'dist/sw.js',
  worker
    .replace("'CACHE_VERSION'", JSON.stringify(cache))
    .replace("'BUILD_ASSETS'", JSON.stringify(files.map((file) => (file === 'index.html' ? '/' : '/' + file)))),
)

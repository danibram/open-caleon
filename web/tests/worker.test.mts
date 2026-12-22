import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

async function install(old: Record<string, string>) {
  const stores = new Map<string, Map<string, Response>>()
  if (Object.keys(old).length)
    stores.set(
      'opencaleon-old',
      new Map(
        Object.entries(old).map(([path, type]) => [
          path,
          new Response('', { headers: { 'content-type': type } }),
        ]),
      ),
    )
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    return { match: async (path: string) => store.get(path), addAll: async () => {} }
  }
  let skipped = 0
  const handlers: Record<string, (event: { waitUntil: (p: Promise<void>) => void }) => void> = {}
  const self = {
    addEventListener: (name: string, handler: (typeof handlers)[string]) => {
      handlers[name] = handler
    },
    skipWaiting: async () => void skipped++,
  }
  runInNewContext(readFileSync('worker.js', 'utf8'), {
    self,
    caches: { open, keys: async () => [...stores.keys()] },
  })
  let done: Promise<void> | undefined
  handlers.install({ waitUntil: (promise) => (done = promise) })
  await done
  return skipped
}

test('the worker takes over at once only from a copy that downloads the page', async () => {
  assert.equal(await install({ '/index.html': 'application/octet-stream' }), 1)
  assert.equal(await install({ '/index.html': 'text/html; charset=utf-8' }), 0)
  assert.equal(await install({ '/': 'text/html; charset=utf-8' }), 0)
  assert.equal(await install({}), 0)
})

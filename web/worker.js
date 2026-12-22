const cacheName = 'CACHE_VERSION'
const files = 'BUILD_ASSETS'
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName)
      await cache.addAll(files)
      if (await downloadsThePage()) await self.skipWaiting()
    })(),
  )
})
// In builds before 0.1.7 the cached page had no HTML type, so browsers downloaded it. That worker stays in
// charge while any old tab is open, and the page never loads: replace it without waiting.
async function downloadsThePage() {
  for (const key of await caches.keys()) {
    if (!key.startsWith('opencaleon-') || key === cacheName) continue
    const page = await (await caches.open(key)).match('/index.html')
    if (page && !page.headers.get('content-type')?.startsWith('text/html')) return true
  }
  return false
}
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((k) => k.startsWith('opencaleon-') && k !== cacheName)
          .map((k) => caches.delete(k)),
      )
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const path = url.pathname === '/index.html' ? '/' : url.pathname
  if (!files.includes(path)) return
  event.respondWith(
    caches.open(cacheName).then(async (cache) => (await cache.match(path)) ?? fetch(request)),
  )
})

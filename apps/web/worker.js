const prefix = 'habit-preview:'
const version = prefix + '__VERSION__'
const assets = new Set(/* files */)

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version)
      await cache.addAll([...assets])
      await self.skipWaiting()
    })(),
  )
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== version) await caches.delete(key)
      }
      // Only previously controlled windows need the new shell on upgrade.
      const windows = await self.clients.matchAll({ type: 'window' })
      await self.clients.claim()
      // Start navigations without awaiting them. Their fetches wait for activation to finish.
      void Promise.allSettled(windows.map((client) => client.navigate(client.url)))
    })(),
  )
})
self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const path = ['/', '/goals', '/progress', '/settings'].includes(url.pathname) ? '/index.html' : url.pathname
  if (!assets.has(path)) return
  event.respondWith(
    (async () => {
      const cache = await caches.open(version)
      return (await cache.match(path)) ?? fetch(request)
    })(),
  )
})

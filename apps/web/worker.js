const prefix = 'habit-shell:'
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
      const keys = await caches.keys()
      // Older builds have no controllerchange handler. Only those windows need
      // a worker-initiated navigation, which can't see the latest pushState URL.
      const legacy = keys.filter((key) => key.startsWith('habit-preview:'))
      const windows = legacy.length ? await self.clients.matchAll({ type: 'window' }) : []
      for (const key of keys) {
        if (legacy.includes(key) || (key.startsWith(prefix) && key !== version)) await caches.delete(key)
      }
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

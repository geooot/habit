const prefix = 'habit-preview:'
const version = prefix + '__VERSION__'
const assets = new Set(/* files */)

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(version).then((cache) => cache.addAll([...assets])))
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== version) await caches.delete(key)
      }
      await self.clients.claim()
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

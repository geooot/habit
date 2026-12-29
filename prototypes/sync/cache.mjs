// Precache the entire Vite output, including dynamic worker chunks and WASM.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const dir = process.argv[2] ?? 'dist'
const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(file => file.isFile() && file.name !== 'sw.js')
  .map(file => file.parentPath.slice(dir.length) + '/' + file.name).sort()
const hash = createHash('sha256')
for (const file of files) hash.update(file).update(readFileSync(dir + file))
writeFileSync(dir + '/sw.js', `
const cache = 'habit-' + '${hash.digest('hex')}'
const files = ${JSON.stringify(files)}
self.oninstall = e => e.waitUntil(caches.open(cache).then(c => c.addAll(files)).then(() => self.skipWaiting()))
self.onactivate = e => e.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith('habit-') && name !== cache) await caches.delete(name)
  }
  await clients.claim()
})())
self.onfetch = e => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  if (files.includes(path)) e.respondWith(caches.open(cache).then(c => c.match(path)))
}
`)

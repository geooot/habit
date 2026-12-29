import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// Cache only the immutable app shell. API responses and personal records
// never enter the service worker cache.
const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== 'sw.js')
  .map((f) => f.parentPath.slice('dist'.length) + '/' + f.name)
  .sort()
const hash = createHash('sha256')
for (const file of files) hash.update(file).update(readFileSync('dist' + file))
const worker = readFileSync('worker.js', 'utf8')
writeFileSync(
  'dist/sw.js',
  worker
    .replace('__VERSION__', hash.update(worker).digest('hex'))
    .replace('/* files */', JSON.stringify(files)),
)

import { build } from 'esbuild'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// Cache only the immutable app shell. API responses and personal records
// never enter the service worker cache.
const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && !['sw.js', 'habit.mjs', 'habit.mjs.sha256'].includes(f.name))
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

// Publish the Node CLI separately so phones never precache the agent download.
await build({
  entryPoints: ['../cli/src/main.ts'],
  outfile: 'dist/habit.mjs',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  minify: true,
  conditions: ['development'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
})
const digest = createHash('sha256').update(readFileSync('dist/habit.mjs')).digest('hex')
writeFileSync('dist/habit.mjs.sha256', digest + '  habit.mjs\n')

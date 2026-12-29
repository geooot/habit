import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { start } from './api.ts'
import { open } from './cli.ts'
import { save, state, sync } from './client.ts'

const [dir, phase] = process.argv.slice(2)
const server = await start()
const stale = open(join(dir, 'stale.sqlite'))
const fresh = open(join(dir, phase + '.sqlite'))
const brush = (day: string) => ({ kind: 'brush' as const, day, deleted: false })
try {
  if (phase === 'backup') {
    await save(stale, brush('2026-12-10'))
    await sync(stale, 'cli')
    await save(fresh, brush('2026-12-11'))
    await sync(fresh, 'web')
    await save(stale, brush('2026-12-12'))
    assert.equal((await state(stale)).pending, 1)
    execFileSync('pg_dump', ['-Fc', '-a', '-t', 'records', '-t', 'reviews', '-t', 'receipts',
      '-f', join(dir, 'source.dump'), 'habit'])
  } else {
    await sync(fresh, 'web')
    assert.equal((await state(fresh)).records.length, 2)
    await sync(stale, 'cli')
    await sync(fresh, 'web')
    const s = await state(stale)
    assert.equal(s.pending, 0)
    assert.equal(s.reviews.length, 0)
    assert.deepEqual(s.records, (await state(fresh)).records)
    assert.deepEqual(s.records.map(r => r.body).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ['2026-12-10', '2026-12-11', '2026-12-12'].map(brush))
    console.log('PASS fresh cluster, restored source rows, rebuilt buckets and stale client with a pending write')
  }
} finally {
  await Promise.all([stale.close(), fresh.close(), server.close()])
}

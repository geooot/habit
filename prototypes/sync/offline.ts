import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { open } from './cli.ts'
import { save } from './client.ts'

// Deliberately skip DB shutdown immediately after the transaction resolves.
if (process.argv[2] === 'abrupt') {
  await save(open(process.argv[3]), { kind: 'brush', day: '2026-12-24', deleted: false }, process.argv[4])
  process.exit(0)
}

const dir = mkdtempSync(join(tmpdir(), 'offline-'))
const file = join(dir, 'habit.sqlite')
function run(...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, ['cli.ts', file, ...args], { encoding: 'utf8' }))
}
try {
  const id = crypto.randomUUID()
  const metric = run('metric', 'Humidity', id)
  assert.equal(metric.pending, 1)
  const logged = run('reading', id, '2026-12-23', '42.5')
  assert.equal(logged.pending, 2)
  assert.equal(logged.records.length, 2)
  assert.deepEqual(run('show'), logged)
  const brush = crypto.randomUUID()
  execFileSync(process.execPath, ['offline.ts', 'abrupt', file, brush])
  const reopened = run('show')
  assert.equal(reopened.pending, 3)
  assert(reopened.records.some((r: { id: string }) => r.id === brush))
  console.log('PASS offline CLI processes and immediate exit without DB close')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

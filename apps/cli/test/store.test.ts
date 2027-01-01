import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { openStore, ProfileBusyError, readStore } from '../src/store.ts'

async function profile(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'habit-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('profiles require no listening sockets and exclude other writers without blocking status', async (t) => {
  const dir = await profile(t)
  t.mock.method(Server.prototype, 'listen', () => {
    throw Object.assign(new Error('listen EPERM'), { code: 'EPERM' })
  })
  const first = await openStore(dir)
  try {
    await assert.rejects(openStore(dir), ProfileBusyError)
    assert.equal(await readStore(dir), undefined)
    const independent = await openStore(join(dir, 'another'))
    independent.close()
  } finally {
    first.close()
  }
  const reopened = await openStore(dir)
  reopened.close()
})

test(
  'an interrupted worker releases the profile without replacing the existing key',
  { timeout: 10000 },
  async (t) => {
    const dir = await profile(t)
    const moduleUrl = new URL('../src/store.ts', import.meta.url)
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { openStore } from '${moduleUrl}'
    const store = await openStore(process.argv[1])
    console.log('locked')
    setInterval(() => void store, 60000)
  `,
        dir,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    const exited = once(child, 'exit')
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    })
    const [ready] = await once(child.stdout, 'data')
    assert.equal(ready.toString().trim(), 'locked')
    const key = await readFile(join(dir, 'local.key'))
    await assert.rejects(openStore(dir), ProfileBusyError)
    child.kill('SIGKILL')
    await exited
    const next = await openStore(dir)
    next.close()
    assert.deepEqual(await readFile(join(dir, 'local.key')), key)
  },
)

test('an unreadable profile releases the lock and keeps the damaged file', async (t) => {
  const dir = await profile(t)
  await writeFile(join(dir, 'profile.blob'), 'preserve')
  for (let i = 0; i < 2; i++) await assert.rejects(openStore(dir), /Missing profile key/)
  assert.equal(await readFile(join(dir, 'profile.blob'), 'utf8'), 'preserve')
})

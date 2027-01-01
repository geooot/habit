import assert from 'node:assert/strict'
import test from 'node:test'
import {
  admit,
  createCountGoal,
  createSnapshot,
  enrollment,
  initialize,
  PeerJournal,
  type Installation,
} from '@habit/client'
import { createController } from '../src/sync.ts'

test('failed background posts back off despite nonce writes and clear the warning on recovery', async (t) => {
  let run!: () => Promise<void>
  let delay = 0
  const browser = {
    window: {
      addEventListener() {},
      setTimeout(task: typeof run, ms: number) {
        run = task
        delay = ms
        return 1
      },
    },
    location: { origin: 'https://habit.example' },
    document: { hidden: false, addEventListener() {} },
    navigator: { onLine: true },
  }
  for (const [key, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const goal = createCountGoal(createSnapshot('home', 'UTC'), {
    title: 'Walk',
    target: 1,
    emoji: '👟',
    start: '2027-01-01',
    weekly: false,
  })
  const state = await initialize('home', 'UTC', [goal.lastOperation!], 'Owner')
  const keys = await enrollment('Reader', 'read')
  state.profile = await admit(state.profile, keys.public, keys.label, keys.access)
  let full = true
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (body.update === undefined) return Response.json({ tails: {}, vectors: [], receipts: [] })
    if (full) return new Response(null, { status: 507 })
    const { nonce } = JSON.parse(Buffer.from(body.proof.split('.')[1], 'base64url').toString())
    return Response.json({ tails: { [keys.public.deviceId]: nonce }, receipts: [] })
  })
  const saved: Installation[] = []
  const controller = await createController({
    state,
    journal: new PeerJournal(),
    write: async (next) => {
      saved.push(next)
    },
    scheduleCheckpoint() {},
    introduction: 'done',
    recoveryKey: state.profile.recoveryKey!,
    async remember() {},
    async replace() {},
  })
  for (const ms of [5000, 10000, 20000, 40000, 60000, 60000]) {
    await run()
    assert.equal(delay, ms)
    assert.match(controller.failure(), /Mailbox full/)
    assert.equal(controller.current().pending.length, 1)
    assert.ok(saved.at(-1)?.mailbox?.posting)
  }
  assert.equal(await controller.sync(keys.public.deviceId), false)
  assert.equal(controller.notice()?.id, keys.public.deviceId)
  assert.match(controller.notice()!.text, /Mailbox full/)
  assert.equal(controller.failure(), '')
  await run()
  assert.equal(controller.failure(), '')
  assert.match(controller.notice()!.text, /Mailbox full/)
  full = false
  await run()
  assert.equal(delay, 1500)
  assert.equal(controller.notice(), undefined)
  assert.equal(controller.failure(), '')
  assert.ok(controller.current().mailbox?.waiting.length)
})

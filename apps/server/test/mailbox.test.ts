import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  admit,
  emptyPeer,
  enrollment,
  initialize,
  member,
  projectPeer,
  peerDelta,
  refresh,
  removeDevice,
  syncMailbox,
  type Installation,
} from '@habit/client'
import { actions } from '@habit/client/actions'
import { listen } from '../src/server.ts'
import { captureExports } from './otlp.ts'

async function devices(temporary = true) {
  const phone = await initialize('account', 'UTC', [], 'Private owner label')
  return { phone, agent: await addDevice(phone, temporary) }
}

async function addDevice(phone: Installation, temporary = false) {
  const keys = await enrollment(
    'Private agent label',
    'edit',
    temporary ? { kind: 'agent', durationMinutes: 60 } : {},
  )
  const profile = await admit(phone.profile, keys.public, keys.label, keys.access, keys)
  phone.profile = profile
  const agent: Installation = {
    profile: await refresh(
      {
        accountId: profile.accountId,
        deviceId: keys.public.deviceId,
        ownerId: profile.ownerId,
        signing: keys.signing,
        receiving: keys.receiving,
        epoch: 0,
        members: [member(profile)],
      },
      profile.directory!,
    ),
    peer: emptyPeer(),
    pending: [],
    automatic: true,
  }
  return agent
}
async function edit(state: Installation, key: string) {
  const local = await actions(state, async (next) => {
    state = next
  })
  await local.create({ title: 'Confidential morning walk', repeat: 'daily', key })
  return state
}
const signal = () => AbortSignal.timeout(5000)
const save = async () => {}

test('encrypted delivery survives a server restart, failed recipient commit and lost receipt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'habit-queue-'))
  const mailboxPath = join(dir, 'inbox.sqlite')
  let server = await listen({ mailboxPath })
  t.after(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { phone, agent } = await devices()
  const queued = await syncMailbox(server.url, await edit(agent, 'one'), save, signal())
  assert.equal(queued.pending.length, 0)
  assert.deepEqual(queued.mailbox?.waiting, [phone.profile.deviceId])
  const latest = await syncMailbox(server.url, await edit(queued, 'two'), save, signal())
  const inspect = new DatabaseSync(mailboxPath, { readOnly: true })
  try {
    const packets = inspect
      .prepare('SELECT payload FROM queue ORDER BY rowid')
      .all()
      .map((row) => row.payload)
    assert.deepEqual(packets, [queued.peer.update, peerDelta(queued.peer, latest.peer)])
    assert.notEqual(packets[1], latest.peer.update)
  } finally {
    inspect.close()
  }
  await server.close()
  const file = await readFile(mailboxPath)
  for (const value of [
    'Confidential morning walk',
    'Private agent label',
    phone.profile.secret!,
    agent.profile.signing.d!,
    agent.profile.receiving!.d!,
  ])
    assert.ok(!file.includes(value))
  server = await listen({ mailboxPath })
  await assert.rejects(
    syncMailbox(
      server.url,
      phone,
      async () => {
        throw new Error('disk full')
      },
      signal(),
    ),
    /disk full/,
  )
  assert.deepEqual((await syncMailbox(server.url, latest, save, signal())).mailbox?.waiting, [
    phone.profile.deviceId,
  ])
  let saved = phone
  const stop = new AbortController()
  await assert.rejects(
    syncMailbox(
      server.url,
      phone,
      async (next) => {
        saved = next
        stop.abort()
      },
      stop.signal,
    ),
  )
  const received = await syncMailbox(server.url, saved, save, signal())
  assert.equal((await projectPeer(received.peer, received.profile)).operations.length, 2)
  const acknowledged = await syncMailbox(server.url, latest, save, signal())
  assert.deepEqual(acknowledged.mailbox?.waiting, [])
  const db = new DatabaseSync(mailboxPath, { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM queue').get()!.n, 0)
  } finally {
    db.close()
  }
})

test('wrong signing key, tampered upload, revocation and stale directory cannot deliver', async (t) => {
  const server = await listen()
  t.after(server.close)
  const { phone, agent } = await devices()
  const wrong = { ...agent, profile: { ...agent.profile, signing: phone.profile.signing } }
  await assert.rejects(syncMailbox(server.url, wrong, save, signal()), /access denied/)
  const changed = await edit(agent, 'one')
  const original = globalThis.fetch
  let replay: RequestInit | undefined
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (body.update) {
      replay = init
      return original(url, { ...init, body: JSON.stringify({ ...body, update: 'AAA' }) })
    }
    return original(url, init)
  })
  await assert.rejects(syncMailbox(server.url, changed, save, signal()), /access denied/)
  t.mock.restoreAll()
  assert.ok(replay)
  assert.equal((await original(server.url + '/mailbox', replay)).status, 200)
  assert.equal((await original(server.url + '/mailbox', replay)).status, 409)
  const revoked = await removeDevice(phone, agent.profile.deviceId)
  const owner = await syncMailbox(server.url, revoked, save, signal())
  assert.equal((await projectPeer(owner.peer, owner.profile)).operations.length, 0)
  await assert.rejects(syncMailbox(server.url, changed, save, signal()), /access denied/)
})

test('a message outlives the sender process but cannot cross an expired membership', async (t) => {
  const server = await listen()
  t.after(server.close)
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  const { phone, agent } = await devices()
  const queued = await syncMailbox(server.url, await edit(agent, 'walk'), save, signal())
  t.mock.timers.tick(3600001)
  const next = await syncMailbox(server.url, phone, save, signal())
  assert.equal((await projectPeer(next.peer, next.profile)).operations.length, 0)
  await assert.rejects(syncMailbox(server.url, queued, save, signal()), /lacks sync/)
})

test('expired queue data is republished on the next sender sync', async (t) => {
  const server = await listen()
  t.after(server.close)
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  const { phone, agent } = await devices(false)
  const queued = await syncMailbox(server.url, await edit(agent, 'walk'), save, signal())
  t.mock.timers.tick(8 * 86400000)
  const missed = await syncMailbox(server.url, phone, save, signal())
  assert.equal((await projectPeer(missed.peer, missed.profile)).operations.length, 0)
  const resent = await syncMailbox(server.url, queued, save, signal())
  assert.notEqual(
    resent.mailbox?.outgoing?.[phone.profile.deviceId].nonce,
    queued.mailbox?.outgoing?.[phone.profile.deviceId].nonce,
  )
  const next = await syncMailbox(server.url, missed, save, signal())
  assert.equal((await projectPeer(next.peer, next.profile)).operations.length, 1)
})

test('pairing seeds history once, then uploads only new operations and no changes on idle checks', async (t) => {
  const server = await listen()
  t.after(server.close)
  let { phone, agent } = await devices(false)
  const original = globalThis.fetch
  const payloads: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const { update } = JSON.parse(String(init.body))
    if (update !== undefined) payloads.push(update)
    return original(url, init)
  })
  for (let i = 0; i < 12; i++) phone = await edit(phone, 'seed-' + i)
  phone = await syncMailbox(server.url, phone, save, signal(), agent.profile.deviceId)
  agent = await syncMailbox(server.url, agent, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(payloads, [phone.peer.update])
  assert.equal((await projectPeer(agent.peer, agent.profile)).operations.length, 12)
  const initial = agent.peer
  agent = await syncMailbox(server.url, await edit(agent, 'thirteen'), save, signal())
  const first = agent.peer
  agent = await syncMailbox(server.url, await edit(agent, 'fourteen'), save, signal())
  assert.deepEqual(payloads.slice(1), [peerDelta(initial, first), peerDelta(first, agent.peer)])
  assert.ok(payloads[1].length + payloads[2].length < payloads[0].length)
  phone = await syncMailbox(server.url, phone, save, signal())
  agent = await syncMailbox(server.url, agent, save, signal())
  assert.equal(payloads.length, 3)
  assert.equal((await projectPeer(phone.peer, phone.profile)).operations.length, 14)
  assert.deepEqual(agent.mailbox?.waiting, [])
  // A fresh backup receipt does not require any encrypted journal bytes.
  await syncMailbox(server.url, phone, save, signal(), agent.profile.deviceId)
  assert.deepEqual(payloads.slice(3), [''])
})

test('a new device gets its seed while an offline device keeps only the deltas it needs', async (t) => {
  const server = await listen()
  t.after(server.close)
  let { phone, agent } = await devices(false)
  const original = globalThis.fetch
  const posts: { recipient: string; update: string }[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const { update, proof } = JSON.parse(String(init.body))
    if (update !== undefined) {
      const { post } = JSON.parse(Buffer.from(proof.split('.')[1], 'base64url').toString())
      posts.push({ recipient: post.recipient, update })
    }
    return original(url, init)
  })
  const older = agent.profile.deviceId
  phone = await syncMailbox(server.url, await edit(phone, 'one'), save, signal(), older)
  agent = await syncMailbox(server.url, agent, save, signal())
  const before = phone.peer
  phone = await syncMailbox(server.url, await edit(phone, 'two'), save, signal())
  const second = phone.peer
  let laptop = await addDevice(phone)
  const newer = laptop.profile.deviceId
  phone = await syncMailbox(server.url, phone, save, signal(), newer)
  laptop = await syncMailbox(server.url, laptop, save, signal())
  assert.deepEqual(posts, [
    { recipient: older, update: before.update },
    { recipient: older, update: peerDelta(before, second) },
    { recipient: newer, update: second.update },
  ])
  phone = await syncMailbox(server.url, await edit(phone, 'three'), save, signal())
  const delta = peerDelta(second, phone.peer)
  assert.deepEqual(posts.slice(3), [
    { recipient: older, update: delta },
    { recipient: newer, update: delta },
  ])
  laptop = await syncMailbox(server.url, laptop, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(phone.mailbox?.waiting, [older])
  agent = await syncMailbox(server.url, agent, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(phone.mailbox?.waiting, [])
  assert.equal(posts.length, 5)
  for (const peer of [agent, laptop])
    assert.equal((await projectPeer(peer.peer, peer.profile)).operations.length, 3)
})

test('a lost upload response does not queue the same operations twice', async (t) => {
  const server = await listen()
  t.after(server.close)
  const { phone, agent } = await devices(false)
  const original = globalThis.fetch
  let saved = await edit(agent, 'first')
  const payloads: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const response = await original(url, init)
    const { update } = JSON.parse(String(init.body))
    if (update) {
      payloads.push(update)
      if (payloads.length === 1) {
        assert.equal(response.status, 200)
        await response.json()
        throw new Error('connection closed')
      }
    }
    return response
  })
  await assert.rejects(
    syncMailbox(
      server.url,
      saved,
      async (next) => {
        saved = next
      },
      signal(),
    ),
    /connection closed/,
  )
  assert.equal(saved.pending.length, 1)
  const retry = await syncMailbox(server.url, await edit(saved, 'second'), save, signal())
  assert.deepEqual(payloads, [saved.peer.update, peerDelta(saved.peer, retry.peer)])
  const received = await syncMailbox(server.url, phone, save, signal())
  assert.equal((await projectPeer(received.peer, received.profile)).operations.length, 2)
})

test('upgrading an old mailbox preserves outstanding deliveries and existing receipts separately', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'habit-upgrade-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const mailboxPath = join(dir, 'old.sqlite')
  const db = new DatabaseSync(mailboxPath)
  try {
    db.exec(`
      CREATE TABLE posts(box TEXT,sender TEXT,nonce TEXT,created INTEGER,proof TEXT,payload TEXT,PRIMARY KEY(box,sender));
      CREATE TABLE deliveries(box TEXT,sender TEXT,recipient TEXT,receipt TEXT,PRIMARY KEY(box,sender,recipient),
        FOREIGN KEY(box,sender) REFERENCES posts(box,sender) ON DELETE CASCADE);
    `)
    db.prepare('INSERT INTO posts VALUES(?,?,?,?,?,?)').run(
      'box',
      'sender',
      'nonce',
      Date.now(),
      'proof',
      'ciphertext',
    )
    db.exec(
      "INSERT INTO deliveries VALUES('box','sender','offline',NULL),('box','sender','online','receipt')",
    )
  } finally {
    db.close()
  }
  const server = await listen({ mailboxPath })
  await server.close()
  const inspect = new DatabaseSync(mailboxPath, { readOnly: true })
  try {
    assert.deepEqual(
      inspect
        .prepare('SELECT recipient,payload FROM queue')
        .all()
        .map((row) => ({ ...row })),
      [{ recipient: 'offline', payload: 'ciphertext' }],
    )
    assert.deepEqual(
      inspect
        .prepare('SELECT recipient,proof FROM receipts')
        .all()
        .map((row) => ({ ...row })),
      [{ recipient: 'online', proof: 'receipt' }],
    )
  } finally {
    inspect.close()
  }
})

test('temporary agent edits reconcile with offline check-ins and survive expiry', async (t) => {
  const server = await listen()
  t.after(server.close)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-04T12:00:00Z') })
  let { phone, agent } = await devices()
  const onPhone = () =>
    actions(phone, async (next) => {
      phone = next
    })
  const onAgent = () =>
    actions(agent, async (next) => {
      agent = next
    })
  const owner = await onPhone()
  const { goalId, itemId } = await owner.create({
    title: 'Walk',
    repeat: 'daily',
    target: 2,
    key: 'walk',
  })
  phone = await syncMailbox(server.url, phone, save, signal())
  agent = await syncMailbox(server.url, agent, save, signal())

  // The agent still sees an unused goal when the phone logs its first walk.
  await (await onPhone()).log({ itemId, key: 'first' })
  t.mock.timers.tick(100)
  await (await onAgent()).update({ goalId, title: 'Stroll', target: 4, key: 'edit' })
  agent = await syncMailbox(server.url, agent, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  agent = await syncMailbox(server.url, agent, save, signal())
  const current = (await onPhone()).due().daily[0]
  assert.equal(current.title, 'Stroll')
  assert.equal(current.entries.length, 1)
  assert.equal(current.target, 2)
  assert.equal((await onAgent()).goals().upcoming.length, 1)

  await (await onAgent()).update({ goalId, cancelUpcoming: true, key: 'cancel' })
  await syncMailbox(server.url, agent, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  t.mock.timers.tick(3600001)
  phone = await removeDevice(phone, agent.profile.deviceId)
  const final = await onPhone()
  assert.deepEqual(final.goals().upcoming, [])
  assert.deepEqual(final.due().daily[0], current)
  assert.equal(final.due().unreadable, 0)
})

function packetCounts(exported: string) {
  const metrics = JSON.parse(exported).resourceMetrics[0].scopeMetrics[0].metrics
  const events = metrics.find((item: { name: string }) => item.name === 'habit.mailbox.packets')
  return Object.fromEntries(
    events.sum.dataPoints.map((p: { attributes: { value: { stringValue: string } }[]; asDouble: number }) => [
      p.attributes[0].value.stringValue,
      Number(p.asDouble),
    ]),
  )
}

test('mailbox telemetry counts committed packets, signed receipts and backlog without identifiers', async (t) => {
  const { telemetry, payloads } = await captureExports(t)
  const server = await listen({ telemetry })
  t.after(server.close)
  const { phone, agent } = await devices(false)
  const first = await syncMailbox(server.url, await edit(agent, 'one'), save, signal())
  const received = await syncMailbox(server.url, phone, save, signal())
  await syncMailbox(server.url, received, save, signal())
  const next = await syncMailbox(server.url, await edit(first, 'two'), save, signal())
  await telemetry.shutdown()
  const exported = payloads.get('/v1/metrics')!
  for (const secret of [
    phone.profile.deviceId,
    agent.profile.deviceId,
    phone.profile.secret!,
    first.peer.update,
    'Private agent label',
    'Confidential morning walk',
  ])
    assert.ok(!exported.includes(secret))
  const metrics = JSON.parse(exported).resourceMetrics[0].scopeMetrics[0].metrics
  const metric = (name: string) =>
    metrics.find((item: { name: string }) => item.name === 'habit.mailbox.' + name)
  const gauge = (name: string) => Number(metric(name).gauge.dataPoints[0].asDouble)
  assert.equal(gauge('queued'), 1)
  assert.equal(gauge('queued.size'), peerDelta(first.peer, next.peer).length)
  assert.ok(gauge('oldest.age') >= 0)
  assert.deepEqual(packetCounts(exported), { queued: 2, acknowledged: 1, expired: 0, removed: 0, reset: 0 })
  assert.equal(Number(metric('delivery.duration').histogram.dataPoints[0].count), 1)
})

test('a rolled-back replica resets a dependent stream without acknowledging it or losing local work', async (t) => {
  const { telemetry, payloads } = await captureExports(t)
  const server = await listen({ telemetry })
  t.after(server.close)
  let { phone, agent } = await devices(false)
  const initial = agent
  phone = await syncMailbox(server.url, await edit(phone, 'base'), save, signal())
  agent = await syncMailbox(server.url, agent, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(phone.mailbox?.waiting, [])
  for (const key of ['second', 'third'])
    phone = await syncMailbox(server.url, await edit(phone, key), save, signal())
  const failed = phone.mailbox!.outgoing![agent.profile.deviceId].nonce
  const local = await edit(initial, 'offline')
  agent = await syncMailbox(server.url, local, save, signal())
  assert.equal(agent.lastSync, undefined)
  assert.equal(agent.pending.length, 0)
  assert.deepEqual(agent.mailbox?.waiting, [phone.profile.deviceId])
  assert.equal((await projectPeer(agent.peer, agent.profile)).operations.length, 1)
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.notEqual(phone.mailbox?.outgoing?.[agent.profile.deviceId]?.nonce, failed)
  assert.deepEqual(phone.mailbox?.waiting, [agent.profile.deviceId])
  agent = await syncMailbox(server.url, agent, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  for (const state of [agent, phone]) {
    assert.equal((await projectPeer(state.peer, state.profile)).operations.length, 4)
    assert.deepEqual(state.mailbox?.waiting, [])
  }
  await telemetry.shutdown()
  const counts = packetCounts(payloads.get('/v1/metrics')!)
  assert.equal(counts.reset, 2)
  assert.equal(counts.queued, counts.acknowledged + counts.reset)
})

test('a signed non-journal packet does not block another sender or outgoing edits', async (t) => {
  const server = await listen()
  t.after(server.close)
  let { phone, agent } = await devices(false)
  let other = await addDevice(phone)
  agent.profile = await refresh(agent.profile, phone.profile.directory!)
  // Yjs array "messages" with one plaintext string instead of an envelope.
  agent.peer = { version: 1, accountId: 'account', update: 'AQEqAAgBCG1lc3NhZ2VzAXcEanVuawA' }
  agent = await syncMailbox(server.url, agent, save, signal(), phone.profile.deviceId)
  other = await syncMailbox(server.url, await edit(other, 'other'), save, signal())
  phone = await syncMailbox(server.url, await edit(phone, 'local'), save, signal())
  assert.equal(phone.peerSync?.[agent.profile.deviceId], undefined)
  assert.ok(phone.peerSync?.[other.profile.deviceId])
  assert.equal(phone.pending.length, 0)
  other = await syncMailbox(server.url, other, save, signal())
  for (const state of [phone, other])
    assert.equal((await projectPeer(state.peer, state.profile)).operations.length, 2)
})

test('an empty backup probe cannot confirm a rolled-back storage replica', async (t) => {
  const server = await listen()
  t.after(server.close)
  let phone = await initialize('account', 'UTC', [], 'Owner')
  const keys = await enrollment('Storage', 'sync')
  phone.profile = await admit(phone.profile, keys.public, keys.label, keys.access)
  const id = keys.public.deviceId
  const profile = await refresh(
    {
      accountId: phone.profile.accountId,
      deviceId: id,
      ownerId: phone.profile.deviceId,
      signing: keys.signing,
      epoch: 0,
      members: [member(phone.profile)],
    },
    phone.profile.directory!,
  )
  const empty = { profile, peer: emptyPeer(), pending: [], automatic: true }
  phone = await syncMailbox(server.url, await edit(phone, 'one'), save, signal())
  await syncMailbox(server.url, empty, save, signal())
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(phone.mailbox?.waiting, [])
  phone = await syncMailbox(server.url, phone, save, signal(), id)
  const restored = await syncMailbox(server.url, empty, save, signal())
  assert.equal(restored.peer.update, '')
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(phone.mailbox?.waiting, [id])
  const repaired = await syncMailbox(server.url, restored, save, signal())
  assert.equal(repaired.peer.update, phone.peer.update)
  phone = await syncMailbox(server.url, phone, save, signal())
  assert.deepEqual(phone.mailbox?.waiting, [])
})

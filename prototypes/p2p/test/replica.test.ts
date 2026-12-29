import { openReplica, type BlobStore } from '../src/blob.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCountGoal, createSnapshot, dayView, logCheck, type Operation } from '@habit/client'
import * as Y from 'yjs'
import { accept, append, createGroup, contentIdentity, invite, messages, project } from '../src/replica.ts'
import { exchange, type Link } from '../src/sync.ts'
import { ownerDevice, guestDevice, syncDevice } from './devices.ts'
import { date, title } from './fixture.ts'

function channel() {
  const inbox: string[] = []
  let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
  return {
    send(data: string) {
      if (waiting) {
        waiting.resolve(data)
        waiting = undefined
      } else inbox.push(data)
    },
    receive() {
      if (inbox.length) return Promise.resolve(inbox.shift()!)
      waiting = Promise.withResolvers<string>()
      return waiting.promise
    },
  }
}
function pair(): [Link, Link] {
  const a = channel(),
    b = channel()
  return [
    { send: a.send, receive: b.receive },
    { send: b.send, receive: a.receive },
  ]
}

const group = createGroup('home', 'UTC')
const snapshot = createCountGoal(createSnapshot('home', 'UTC'), {
  title,
  emoji: '🎯',
  weekly: false,
  start: date,
  target: 2,
})
const log = logCheck(snapshot, dayView(snapshot, date).daily[0], date)
const owner = await contentIdentity(ownerDevice),
  guest = await contentIdentity(guestDevice),
  unknown = await contentIdentity({ ...ownerDevice, deviceId: 'unapproved' })
const contacts = [owner.contact, guest.contact]

test('an invitation is bound to the approved recipient and pinned owner', async () => {
  const invitation = await invite(owner, guest.contact, group)
  assert.deepEqual(await accept(guest, owner.contact, invitation), group)
  await assert.rejects(accept(unknown, owner.contact, invitation))
  await assert.rejects(accept(guest, unknown.contact, invitation))
})

test('concurrent corrections converge in opposite receipt orders and retain the losing proposal', async () => {
  const a = new Y.Doc(),
    b = new Y.Doc()
  const previous = log.entries[0]
  const correction = (id: string): Operation => ({
    id,
    change: { kind: 'correct', previous, entry: { ...previous, values: { note: id } } },
  })
  await append(a, group, owner, snapshot.lastOperation!, 1)
  await append(a, group, owner, log.lastOperation!, 2)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  await append(a, group, owner, correction('b'), 3)
  await append(b, group, guest, correction('a'), 3)
  const [left, right] = pair()
  await Promise.all([
    exchange({ doc: a, device: ownerDevice }, guestDevice, left),
    exchange({ doc: b, device: guestDevice }, ownerDevice, right),
  ])
  const result = await project(a, group, ownerDevice, contacts)
  assert.deepEqual(result, await project(b, group, ownerDevice, contacts))
  assert.deepEqual(result.review, ['b'])
  assert.equal(result.snapshot.entries[0].values.note, 'a')
  assert.equal(messages(a).length, 4)
})

test('unauthorized or unreadable events never contribute and later valid events still apply', async () => {
  const doc = new Y.Doc()
  await append(doc, group, unknown, log.lastOperation!, 2)
  await append(doc, createGroup('home', 'UTC'), owner, log.lastOperation!, 2)
  await append(doc, group, owner, log.lastOperation!, 2)
  await append(doc, group, owner, snapshot.lastOperation!, 1)
  const result = await project(doc, group, ownerDevice, contacts)
  assert.equal(result.unreadable, 2)
  assert.equal(dayView(result.snapshot, date).dailyScore, 0.5)
})

test('lost acknowledgement and retry leave one copy, including a multi-frame note', async () => {
  const a = new Y.Doc(),
    b = new Y.Doc()
  const large = logCheck(snapshot, dayView(snapshot, date).daily[0], date, { note: 'a'.repeat(22000) })
  await append(a, group, owner, snapshot.lastOperation!, 1)
  await append(a, group, owner, large.lastOperation!, 2)
  const [left, right] = pair()
  let saved = false
  const original = right.send
  right.send = (msg) => original(msg === 'stored' ? 'lost' : msg)
  await Promise.all([
    assert.rejects(exchange({ doc: a, device: ownerDevice }, guestDevice, left), /acknowledgement/),
    exchange(
      {
        doc: b,
        device: guestDevice,
        commit: async () => {
          saved = true
        },
      },
      ownerDevice,
      right,
    ),
  ])
  assert.equal(saved, true)
  const [retry, receiver] = pair()
  const [sent] = await Promise.all([
    exchange({ doc: a, device: ownerDevice }, guestDevice, retry),
    exchange({ doc: b, device: guestDevice }, ownerDevice, receiver),
  ])
  assert.equal(sent.sent, 2)
  assert.equal(messages(b).length, 2)
  assert.equal(
    (await project(b, group, ownerDevice, contacts)).snapshot.entries[0].values.note,
    large.entries[0].values.note,
  )
})

test('replication refuses plaintext and destructive Yjs updates', async () => {
  for (const kind of ['plaintext', 'delete']) {
    const a = new Y.Doc(),
      b = new Y.Doc()
    await append(a, group, owner, snapshot.lastOperation!, 1)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    if (kind === 'delete') messages(a).delete(0)
    else messages(a).push(['unexpected plaintext'])
    const [left, right] = pair()
    const sending = exchange({ doc: a, device: ownerDevice }, guestDevice, left)
    await assert.rejects(
      exchange({ doc: b, device: guestDevice }, ownerDevice, right),
      /Unexpected deletion|Only encrypted/,
    )
    right.send('failed')
    await assert.rejects(sending, /acknowledgement/)
    assert.equal(messages(b).length, 1)
  }
})

test('sync-only devices never get application keys, invitations, plaintext or author rights', async () => {
  const restricted = { ...guest.contact, device: syncDevice }
  await assert.rejects(contentIdentity(syncDevice), /decrypt/)
  await assert.rejects(invite(owner, restricted, group), /decrypt/)
  await assert.rejects(invite(guest, owner.contact, group), /manage/)
  const invitation = await invite(owner, guest.contact, group)
  await assert.rejects(accept({ ...guest, contact: restricted }, owner.contact, invitation), /decrypt/)
  const doc = new Y.Doc()
  await assert.rejects(
    append(doc, group, { ...guest, contact: restricted }, log.lastOperation!, 2),
    /entries/,
  )
  await assert.rejects(project(doc, group, syncDevice, contacts), /decrypt/)
  await append(doc, group, owner, snapshot.lastOperation!, 1)
  await append(doc, group, guest, log.lastOperation!, 2)
  // Even a valid signature cannot authorize a change outside pinned permissions.
  const projected = await project(doc, group, ownerDevice, [owner.contact, restricted])
  assert.equal(projected.unreadable, 1)
  assert.deepEqual(projected.snapshot.entries, [])
})

test('revoked and foreign members exchange no metadata', async () => {
  const local = { device: ownerDevice, doc: new Y.Doc() }
  const [link] = pair()
  let sent = 0
  link.send = () => {
    sent++
  }
  for (const other of [
    { ...guestDevice, accountId: 'elsewhere' },
    { ...syncDevice, revokedAt: '2027-01-04T00:00:00Z' },
  ]) {
    await assert.rejects(exchange(local, other, link), /sync access/)
    await assert.rejects(exchange({ ...local, device: other }, ownerDevice, link), /sync access/)
  }
  assert.equal(sent, 0)
})

test('a sync-only replica can forward encrypted operations through a generic blob store', async () => {
  let bytes: Uint8Array | undefined
  const blob: BlobStore = {
    read: async () => bytes,
    write: async (data) => {
      bytes = data
    },
  }
  const writer = { device: ownerDevice, doc: new Y.Doc() }
  const reader = { device: guestDevice, doc: new Y.Doc() }
  const first = await openReplica(syncDevice, blob)
  await append(writer.doc, group, owner, snapshot.lastOperation!, 1)
  const [a, b] = pair()
  const [saved] = await Promise.all([exchange(writer, syncDevice, a), exchange(first, ownerDevice, b)])
  assert.equal(saved.ack, 'stored')
  first.doc.destroy()
  const restored = await openReplica(syncDevice, blob)
  const [c, d] = pair()
  await Promise.all([exchange(restored, guestDevice, c), exchange(reader, syncDevice, d)])
  assert.deepEqual(messages(reader.doc).toArray(), messages(writer.doc).toArray())
  const result = await project(reader.doc, group, guestDevice, contacts)
  assert.equal(result.snapshot.revisions[0].title, title)
})

test('a failed blob write cannot acknowledge durable storage', async () => {
  const replica = await openReplica(syncDevice, {
    read: async () => undefined,
    write: async () => {
      throw new Error('Full')
    },
  })
  const [a, b] = pair()
  const sent: string[] = []
  const observe = b.send
  b.send = (value) => {
    sent.push(value)
    observe(value)
  }
  const sender = exchange({ device: ownerDevice, doc: new Y.Doc() }, syncDevice, a)
  await assert.rejects(exchange(replica, ownerDevice, b), /Full/)
  assert.equal(sent.includes('stored'), false)
  b.send('failed')
  await assert.rejects(sender, /acknowledgement/)
})

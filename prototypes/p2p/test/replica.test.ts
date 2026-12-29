import test from 'node:test'
import assert from 'node:assert/strict'
import { createCountGoal, createSnapshot, dayView, logCheck, type Operation } from '@habit/client'
import * as Y from 'yjs'
import { accept, append, createGroup, identity, invite, messages, project } from '../src/replica.ts'
import { exchange, type Link } from '../src/sync.ts'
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
const owner = await identity(),
  guest = await identity(),
  unknown = await identity()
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
  await Promise.all([exchange(a, left), exchange(b, right)])
  const result = await project(a, group, contacts)
  assert.deepEqual(result, await project(b, group, contacts))
  assert.deepEqual(result.review, ['b'])
  assert.equal(result.snapshot.entries[0].values.note, 'a')
  assert.equal(messages(a).length, 4)
})

test('unauthorized or unreadable events never contribute and later valid events still apply', async () => {
  const doc = new Y.Doc()
  await append(doc, group, unknown, log.lastOperation!, 2)
  await append(doc, createGroup('other', 'UTC'), owner, log.lastOperation!, 2)
  await append(doc, group, owner, log.lastOperation!, 2)
  await append(doc, group, owner, snapshot.lastOperation!, 1)
  const result = await project(doc, group, contacts)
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
    assert.rejects(exchange(a, left), /acknowledgement/),
    exchange(b, right, () => {
      saved = true
    }),
  ])
  assert.equal(saved, true)
  const [retry, receiver] = pair()
  const [sent] = await Promise.all([exchange(a, retry), exchange(b, receiver)])
  assert.equal(sent.sent, 2)
  assert.equal(messages(b).length, 2)
  assert.equal(
    (await project(b, group, contacts)).snapshot.entries[0].values.note,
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
    const sending = exchange(a, left)
    await assert.rejects(exchange(b, right), /Unexpected deletion|Only encrypted/)
    right.send('failed')
    await assert.rejects(sending, /acknowledgement/)
    assert.equal(messages(b).length, 1)
  }
})

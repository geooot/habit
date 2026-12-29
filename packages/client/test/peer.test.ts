import assert from 'node:assert/strict'
import test from 'node:test'
import { base64url } from 'jose'
import { createSnapshot, createCountGoal, dayView, logCheck, type Operation } from '../src/index.ts'
import { admit, createOwner, enrollment, member, refresh, revoke } from '../src/pairing.ts'
import { messages, openPeer, savePeer } from '../src/delta.ts'
import { writer } from '../src/journal.ts'
import type { Link, Profile } from '../src/protocol.ts'
import {
  acceptedHistory,
  addLocal,
  addLocals,
  emptyPeer,
  exchange,
  projectPeer,
  resolveReview,
  upgradePeer,
  type PeerState,
} from '../src/peer.ts'

function queue(): Link {
  const inbox: string[] = []
  let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
  return {
    send(data) {
      assert.ok(data.length <= 12_000)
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
  const a = queue(),
    b = queue()
  return [
    { send: a.send, receive: b.receive },
    { send: b.send, receive: a.receive },
  ]
}

const accountId = 'home'
const date = '2027-01-04'
const goal = createCountGoal(createSnapshot(accountId, 'UTC'), {
  title: 'Private goal',
  emoji: '🪥',
  target: 2,
  start: date,
  weekly: false,
})
const task = dayView(goal, date).daily[0]
const log = logCheck(goal, task, date)
const original = log.entries[0]
const start = { ...goal.lastOperation!, id: 'z-goal' }
const first = { ...log.lastOperation!, id: 'y-first' }
function correction(id: string): Operation {
  return { id, change: { kind: 'correct', previous: original, entry: { ...original, values: { note: id } } } }
}

async function fixture() {
  let owner = await createOwner(accountId, 'UTC', 'Owner')
  const guest = await enrollment('Laptop', 'edit')
  const relay = await enrollment('Relay', 'sync')
  const phone = await enrollment('Phone', 'log')
  for (const enrollment of [guest, relay, phone]) {
    owner = await admit(owner, enrollment.public, enrollment.label, enrollment.access)
  }
  const profile = (enrollment: typeof guest) =>
    refresh(
      {
        accountId,
        signing: enrollment.signing,
        receiving: enrollment.receiving,
        deviceId: enrollment.public.deviceId,
        ownerId: owner.deviceId,
        members: [member(owner)],
        epoch: 0,
      },
      owner.directory!,
    )
  return { owner, guest: await profile(guest), relay: await profile(relay), phone: await profile(phone) }
}
const { owner, guest, relay, phone } = await fixture()
const base = await addLocals(emptyPeer(), owner, [start, first])

async function sync(a: Profile, state: PeerState, b: Profile, other: PeerState) {
  const [left, right] = pair()
  const saved: PeerState[] = []
  const commit = async (state: PeerState) => {
    saved.push(JSON.parse(JSON.stringify(state)))
  }
  const [one, two] = await Promise.all([
    exchange(state, a, member(b).device, left, commit),
    exchange(other, b, member(a).device, right, commit),
  ])
  assert.deepEqual(one, two)
  assert.deepEqual(saved, [one, two])
  return one
}

test('storage relays only ciphertext across restart, then incremental sync and retry preserve both logs', async () => {
  assert.equal(relay.secret, undefined)
  const note = 'Private note'.repeat(3000)
  const extra = logCheck(goal, task, date, { note }).lastOperation!
  const local = await addLocal(base, owner, extra)
  const cache = await sync(owner, local, relay, emptyPeer())
  const bytes = new TextDecoder().decode(base64url.decode(cache.update))
  for (const text of ['Private goal', 'Private note', date, original.entryId, owner.secret!]) {
    assert.equal(bytes.includes(text), false)
  }
  await assert.rejects(projectPeer(cache, relay), /decrypt/)
  await assert.rejects(addLocal(cache, relay, extra), /decrypt/)
  const downloaded = await sync(relay, JSON.parse(JSON.stringify(cache)), guest, base)
  const { snapshot, operations, review, unreadable } = await projectPeer(downloaded, guest)
  assert.deepEqual(operations, [start, first, extra])
  assert.equal(dayView(snapshot, date).dailyScore, 1)
  assert.equal(snapshot.entries[1].values.note, note)
  assert.deepEqual(review, [])
  assert.equal(unreadable, 0)
  assert.deepEqual(await sync(guest, downloaded, owner, local), local)
  assert.deepEqual(await addLocal(local, owner, extra), local)
  await assert.rejects(addLocal(local, owner, { ...first, id: extra.id }), /already in use/)
})

test('concurrent corrections converge on the earlier eligible ID with both proposals retained', async () => {
  const a = await addLocal(base, owner, correction('b'))
  const b = await addLocal(base, guest, correction('a'))
  const left = await sync(owner, a, guest, b)
  const right = await sync(guest, b, owner, a)
  const view = await projectPeer(left, owner)
  assert.deepEqual(view, await projectPeer(right, guest))
  assert.deepEqual(view.review, ['b'])
  assert.deepEqual(view.proposals, [correction('b')])
  assert.deepEqual(view.operations, [start, first, correction('a')])
  assert.equal(view.snapshot.entries[0].values.note, 'a')
  const retracted: Operation = { id: '0', change: { kind: 'retract', previous: view.snapshot.entries[0] } }
  const resolved = await projectPeer(await addLocal(left, guest, retracted), owner)
  assert.deepEqual(resolved.snapshot.entries, [])
  assert.deepEqual(resolved.snapshot.retractedIds, [original.entryId])
})

test('changed content under one ID is quarantined but exact retries on separate peers count once', async () => {
  const a = await addLocal(base, owner, correction('dup'))
  const retry = await addLocal(base, guest, correction('dup'))
  const once = await projectPeer(await sync(owner, a, guest, retry), guest)
  assert.equal(once.operations.length, 3)
  assert.deepEqual(once.review, [])
  const b = await addLocal(base, guest, { ...correction('other'), id: 'dup' })
  const result = await projectPeer(await sync(owner, a, guest, b), guest)
  assert.deepEqual(result.review, ['dup'])
  assert.equal(result.proposals.length, 2)
  assert.deepEqual(result.snapshot.entries, [original])
})

test('a lost acknowledgement retries the same ciphertext and a failed commit never promises storage', async () => {
  for (const failure of [false, true]) {
    const [left, right] = pair()
    const send = right.send
    const frames: string[] = []
    right.send = (data) => {
      frames.push(data)
      send(data === 'stored' ? 'lost' : data)
    }
    let saved = emptyPeer()
    const sender = exchange(base, owner, member(relay).device, left, async () => {})
    const receiver = exchange(saved, relay, member(owner).device, right, async (next) => {
      if (failure) throw new Error('Disk full')
      saved = next
    })
    if (failure) {
      await assert.rejects(receiver, /Disk full/)
      assert.equal(frames.includes('stored'), false)
      send('failed')
    } else {
      await receiver
      assert.deepEqual(saved, base)
    }
    await assert.rejects(sender, /acknowledgement/)
    assert.deepEqual(await sync(owner, base, relay, saved), base)
  }
})

test('rotation authenticates the exact history cutoff and preserves an offline survivor’s pending work', async () => {
  const checkpoint = await addLocal(base, guest, correction('before'))
  const stale = await addLocal(checkpoint, guest, logCheck(goal, task, date).lastOperation!)
  const pending = logCheck(goal, task, date).lastOperation!
  const offline = await addLocal(stale, phone, pending)
  const hashes = await acceptedHistory(checkpoint, owner)
  assert.equal(hashes.length, 3)
  const next = await revoke(owner, guest.deviceId, hashes)
  const survivor = await refresh(phone, next.directory!)
  const upgraded = await upgradePeer(offline, survivor)
  assert.deepEqual(await upgradePeer(upgraded, survivor), upgraded)
  const state = await sync(next, checkpoint, survivor, upgraded)
  const view = await projectPeer(state, next)
  assert.equal(view.snapshot.entries[0].values.note, 'before')
  assert.equal(view.snapshot.entries.length, 2)
  assert.equal(view.operations.at(-1)?.id, pending.id)
  assert.equal((await projectPeer(state, guest)).unreadable, 1)
  let sent = false
  const link: Link = {
    send() {
      sent = true
    },
    receive: async () => '',
  }
  await assert.rejects(
    exchange(state, next, member(guest).device, link, async () => {}),
    /sync access/,
  )
  assert.equal(sent, false)
})

test('missing dependencies defer replay, and unrelated rejected or unreadable events do not block a valid event', async () => {
  const doc = openPeer(base, accountId)
  const seal = await writer(owner)
  const missing = logCheck(goal, task, date).lastOperation!
  const other = logCheck(goal, task, date).lastOperation!
  messages(doc).push([
    await seal({ operation: missing, parents: [other.id], before: [null] }),
    await seal({ operation: correction('bad-version'), parents: [first.id], before: [null] }),
  ])
  const wrongKey = await writer({
    ...owner,
    secret: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
  })
  messages(doc).push([await wrongKey({ operation: other, parents: [], before: [null] })])
  const before = await projectPeer(savePeer(doc, accountId), owner)
  assert.deepEqual(before.review, ['bad-version', missing.id].sort())
  assert.equal(before.unreadable, 1)
  messages(doc).push([await seal({ operation: other, parents: [first.id], before: [null] })])
  const after = await projectPeer(savePeer(doc, accountId), owner)
  assert.deepEqual(after.review, ['bad-version'])
  assert.deepEqual(after.operations, [start, first, other, missing])
})

test('account, batch permissions, signing identity and journal framing are enforced', async () => {
  const extra = logCheck(goal, task, date).lastOperation!
  await assert.rejects(
    addLocal(base, phone, {
      id: 'mixed',
      change: {
        kind: 'batch',
        changes: [
          { kind: 'log', entry: original },
          { kind: 'revision', revision: goal.revisions[0] },
        ],
      },
    }),
    /goals/,
  )
  await assert.rejects(addLocal(base, { ...guest, signing: owner.signing }, extra), /identity/)
  await assert.rejects(projectPeer(base, { ...owner, accountId: 'elsewhere' }), /account/)
  for (const kind of ['deletion', 'plaintext']) {
    const doc = openPeer(base, accountId)
    if (kind === 'deletion') messages(doc).delete(0)
    else messages(doc).push(['Private goal'])
    await assert.rejects(projectPeer(savePeer(doc, accountId), owner), /deletions|encrypted/)
  }
})

test('concurrent changes to different dates still compare the same goal timeline version', async () => {
  function revise(id: string, effectiveFrom: string): Operation {
    return {
      id,
      change: { kind: 'revision', revision: { ...goal.revisions[0], revisionId: id, effectiveFrom } },
    }
  }
  const a = await addLocal(base, owner, revise('b', '2027-01-05'))
  const b = await addLocal(base, guest, revise('a', '2027-01-06'))
  const state = await sync(owner, a, guest, b)
  const result = await projectPeer(state, guest)
  assert.deepEqual(result.review, ['b'])
  assert.equal(result.snapshot.revisions.length, 2)
  assert.equal(result.snapshot.revisions[1].revisionId, 'a')
})

test('a stale edit of a restored value is rejected even if its previous entry matches again', async () => {
  const edit = correction('a')
  const changed = { ...original, values: { note: 'a' } }
  const reset: Operation = { id: 'b', change: { kind: 'correct', previous: changed, entry: original } }
  const a = await addLocals(base, owner, [edit, reset])
  const b = await addLocal(base, guest, correction('c'))
  const result = await projectPeer(await sync(owner, a, guest, b), guest)
  assert.deepEqual(result.review, ['c'])
  assert.deepEqual(result.snapshot.entries, [original])
})

test('source-bound imports respect manual changes and leave a source tombstone after retraction', async () => {
  const members = phone.members.map((m) =>
    m.device.deviceId === phone.deviceId
      ? {
          ...m,
          sourceId: 'provider',
          device: { ...m.device, capabilities: ['sync', 'decrypt', 'import'] as const },
        }
      : m,
  )
  const importer = { ...phone, members }
  const client = { ...owner, members }
  const origin = { sourceId: 'provider', externalKey: 'observation' }
  const entry = { ...original, entryId: 'imported', origin }
  const imported: Operation = { id: 'import', change: { kind: 'log', entry } }
  const state = await addLocal(base, importer, imported)
  const manual = { ...entry, values: { note: 'reviewed' } }
  const edited = await addLocal(state, client, {
    id: 'manual',
    change: { kind: 'correct', previous: entry, entry: manual },
  })
  await assert.rejects(
    addLocal(edited, importer, { id: 'overwrite', change: { kind: 'correct', previous: manual, entry } }),
    /manually/,
  )
  await assert.rejects(
    addLocal(base, importer, {
      id: 'foreign',
      change: { kind: 'log', entry: { ...entry, origin: { ...origin, sourceId: 'foreign' } } },
    }),
    /source/,
  )
  const deleted = await addLocal(edited, client, {
    id: 'remove',
    change: { kind: 'retract', previous: manual },
  })
  await assert.rejects(
    addLocal(deleted, importer, {
      id: 'replay',
      change: { kind: 'log', entry: { ...entry, entryId: 'duplicate' } },
    }),
    /already recorded/,
  )
})

test('one-per-window races retain both proposals and only one reading', async () => {
  const revision = goal.revisions[0]
  const singleton = {
    ...revision,
    items: [
      {
        ...revision.items[0],
        mode: 'onePerWindow' as const,
        target: {
          ...revision.items[0].target,
          test: { op: 'atLeast' as const, value: 1 },
        },
      },
    ],
  }
  const initial = await addLocal(emptyPeer(), owner, {
    id: 'setup',
    change: { kind: 'revision', revision: singleton },
  })
  const a = await addLocal(initial, owner, {
    id: 'b',
    change: { kind: 'log', entry: { ...original, values: { note: 'alternate' } } },
  })
  const b = await addLocal(initial, guest, {
    id: 'a',
    change: { kind: 'log', entry: { ...original, entryId: 'winning' } },
  })
  const merged = await sync(owner, a, guest, b)
  const result = await projectPeer(merged, owner)
  assert.deepEqual(result.review, ['b'])
  assert.equal(result.snapshot.entries.length, 1)
  assert.equal(result.snapshot.entries[0].entryId, 'winning')
  const retry = await resolveReview(merged, guest, result.reviews[0], 'retry', 'resolve')
  const resolved = await projectPeer(retry, owner)
  assert.deepEqual(resolved.review, [])
  assert.equal(resolved.snapshot.entries.length, 1)
  assert.equal(resolved.snapshot.entries[0].entryId, 'winning')
  assert.equal(resolved.snapshot.entries[0].values.note, 'alternate')
})

async function corrections() {
  const state = await sync(
    owner,
    await addLocal(base, owner, correction('b')),
    guest,
    await addLocal(base, guest, correction('a')),
  )
  const item = (await projectPeer(state, phone)).reviews[0]
  return { state, item }
}

test('keep and retry decisions survive restart, verification, and delivery to other clients', async () => {
  const { state, item } = await corrections()
  assert.ok(item.canRetry && item.canDismiss)
  assert.equal(item.id, 'b')
  for (const action of ['keep', 'retry'] as const) {
    const next = await resolveReview(state, phone, item, action, 'decision')
    const received = await sync(owner, state, phone, JSON.parse(JSON.stringify(next)))
    const view = await projectPeer(received, owner)
    assert.deepEqual(view.reviews, [])
    assert.equal(view.snapshot.entries[0].values.note, action === 'retry' ? 'b' : 'a')
    assert.equal(view.operations.at(-1)?.id, action === 'retry' ? 'decision' : 'a')
    assert.deepEqual(await resolveReview(next, phone, item, action, 'decision'), next)
    const rotated = await revoke(owner, phone.deviceId, await acceptedHistory(received, owner))
    assert.deepEqual(await projectPeer(received, rotated), view)
  }
})

test('a stale review cannot dismiss or replace a newer entry, including a change arriving after a decision', async () => {
  const { state, item } = await corrections()
  const previous = (await projectPeer(state, owner)).snapshot.entries[0]
  const edit: Operation = {
    id: 'd',
    change: { kind: 'correct', previous, entry: { ...previous, values: { note: 'fresh' } } },
  }
  const changed = await addLocal(state, owner, edit)
  for (const action of ['keep', 'retry'] as const) {
    await assert.rejects(resolveReview(changed, phone, item, action, 'e'), /changed/)
    const offline = await resolveReview(state, phone, item, action, 'e')
    const merged = await sync(owner, changed, phone, offline)
    const view = await projectPeer(merged, owner)
    assert.equal(view.snapshot.entries[0].values.note, 'fresh')
    assert.deepEqual(view.review, ['b'])
    const updated = await resolveReview(merged, owner, view.reviews[0], 'retry', 'new')
    assert.equal((await projectPeer(updated, owner)).snapshot.entries[0].values.note, 'b')
  }
})

test('a read-only device cannot resolve conflicts even with forged local UI flags', async () => {
  const { state, item } = await corrections()
  const reader: Profile = {
    ...phone,
    members: phone.members.map((m) =>
      m.device.deviceId === phone.deviceId
        ? { ...m, device: { ...m.device, capabilities: ['sync', 'decrypt'] } }
        : m,
    ),
  }
  const review = (await projectPeer(state, reader)).reviews[0]
  assert.equal(review.canDismiss, false)
  assert.equal(review.canRetry, false)
  for (const action of ['keep', 'retry'] as const) {
    await assert.rejects(resolveReview(state, reader, item, action, 'x'), /access/)
  }
})

test('duplicate IDs may be dismissed together but cannot be retried ambiguously', async () => {
  const a = await addLocal(base, owner, correction('id'))
  const b = await addLocal(base, guest, { ...correction('changed'), id: 'id' })
  const state = await sync(owner, a, guest, b)
  const item = (await projectPeer(state, owner)).reviews[0]
  assert.ok(item.canDismiss && !item.canRetry)
  await assert.rejects(resolveReview(state, owner, item, 'retry', 'decision'), /Cannot retry/)
  const next = await resolveReview(state, guest, item, 'keep', 'decision')
  const result = await projectPeer(next, owner)
  assert.deepEqual(result.review, [])
  assert.deepEqual(result.snapshot.entries, [original])
})

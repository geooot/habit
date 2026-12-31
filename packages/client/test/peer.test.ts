import assert from 'node:assert/strict'
import test from 'node:test'
import { base64url } from 'jose'
import { createSnapshot, createCountGoal, dayView, logCheck, type Operation } from '../src/index.ts'
import { admit, createOwner, enrollment, member, refresh, revoke } from '../src/pairing.ts'
import { messages, openPeer, peerDelta, restorePeer, savePeer } from '../src/delta.ts'
import { writer } from '../src/journal.ts'
import { exportBackup, readBackup, verifiedArchive } from '../src/backup.ts'
import { newRecoveryKey, protect } from '../src/sealed.ts'
import type { Link, Profile } from '../src/protocol.ts'
import {
  PeerJournal,
  acceptedHistory,
  addLocal,
  addLocals,
  emptyPeer,
  exchange,
  projectPeer,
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
  const { snapshot, operations, unreadable } = await projectPeer(downloaded, guest)
  assert.deepEqual(operations, [start, first, extra])
  assert.equal(dayView(snapshot, date).dailyScore, 1)
  assert.equal(snapshot.entries[1].values.note, note)
  assert.equal(unreadable, 0)
  assert.deepEqual(await sync(guest, downloaded, owner, local), local)
  assert.deepEqual(await addLocal(local, owner, extra), local)
  await assert.rejects(addLocal(local, owner, { ...first, id: extra.id }), /already in use/)
})

test('latest correction wins on both peers despite owner status and operation ID', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const a = await addLocal(base, owner, correction('b'))
  t.mock.timers.tick(1)
  const b = await addLocal(base, guest, correction('z'))
  const left = await sync(owner, a, guest, b)
  const right = await sync(guest, b, owner, a)
  const view = await projectPeer(left, owner)
  assert.deepEqual(view, await projectPeer(right, guest))
  assert.deepEqual(view.operations, [start, first, correction('z')])
  assert.equal(view.snapshot.entries[0].values.note, 'z')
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
  const b = await addLocal(base, guest, { ...correction('other'), id: 'dup' })
  const result = await projectPeer(await sync(owner, a, guest, b), guest)
  assert.deepEqual(result.operations, [start, first])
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
  assert.deepEqual(before.operations, [start, first])
  assert.equal(before.unreadable, 1)
  messages(doc).push([await seal({ operation: other, parents: [first.id], before: [null] })])
  const after = await projectPeer(savePeer(doc, accountId), owner)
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

test('owner wins concurrent changes to the same goal timeline at the same time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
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
  assert.equal(result.snapshot.revisions.length, 2)
  assert.equal(result.snapshot.revisions[1].revisionId, 'b')
})

test('the latest edit on a branch wins even when it restores the original value', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const edit = correction('a')
  const changed = { ...original, values: { note: 'a' } }
  const reset: Operation = { id: 'b', change: { kind: 'correct', previous: changed, entry: original } }
  const startEdit = await addLocal(base, guest, edit)
  t.mock.timers.tick(1)
  const b = await addLocal(base, owner, correction('0'))
  t.mock.timers.tick(1)
  const a = await addLocal(startEdit, guest, reset)
  const result = await projectPeer(await sync(owner, a, guest, b), guest)
  assert.deepEqual(result.operations, [start, first, edit, reset])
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

test('one-per-window races with distinct entry IDs keep only the latest reading', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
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
  t.mock.timers.tick(1)
  const b = await addLocal(initial, guest, {
    id: 'z',
    change: { kind: 'log', entry: { ...original, entryId: 'winning' } },
  })
  const merged = await sync(owner, a, guest, b)
  const result = await projectPeer(merged, owner)
  assert.equal(result.snapshot.entries.length, 1)
  assert.equal(result.snapshot.entries[0].entryId, 'winning')
  assert.deepEqual(result, await projectPeer(merged, guest))
})

test('tied edits prefer the owner and then the lower device ID, independent of delivery order', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const [low, high] = [phone, guest].sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1))
  const a = await addLocal(base, low, correction('y-low'))
  const b = await addLocal(base, high, correction('a-high'))
  const c = await addLocal(base, owner, correction('z-owner'))
  const pair = await sync(low, a, high, b)
  assert.equal((await projectPeer(pair, owner)).snapshot.entries[0].values.note, 'y-low')
  const one = await sync(low, pair, owner, c)
  const two = await sync(high, await sync(high, b, owner, c), low, a)
  const view = await projectPeer(one, high)
  assert.deepEqual(view, await projectPeer(two, low))
  assert.equal(view.snapshot.entries[0].values.note, 'z-owner')
})

test('unrelated offline writes neither delay nor promote a competing edit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const old = await addLocal(base, owner, correction('a-old'))
  const other = logCheck(goal, task, date).lastOperation!
  const extra = logCheck(goal, task, date).lastOperation!
  const before = await addLocal(base, guest, { ...other, id: 'z-extra' })
  t.mock.timers.tick(1)
  const recent = await addLocal(before, guest, correction('b-new'))
  t.mock.timers.tick(1)
  const later = await addLocal(old, owner, extra)
  const state = await sync(owner, later, guest, recent)
  const view = await projectPeer(state, owner)
  assert.equal(view.snapshot.entries.length, 3)
  assert.equal(view.snapshot.entries[0].values.note, 'b-new')
  const current = view.snapshot.entries[0]
  const next = await addLocal(state, owner, {
    id: 'new-edit',
    change: { kind: 'correct', previous: current, entry: { ...current, values: { note: 'after merge' } } },
  })
  assert.equal((await projectPeer(next, guest)).snapshot.entries[0].values.note, 'after merge')
})

test('a concurrent retraction and correction use the edit time, preserved across key rotation', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const remove: Operation = { id: 'remove', change: { kind: 'retract', previous: original } }
  const earlier = await addLocal(base, phone, remove)
  t.mock.timers.tick(1)
  const edit = await addLocal(base, owner, correction('edit'))
  t.mock.timers.tick(1)
  const later = await addLocal(base, phone, remove)
  const rotated = await revoke(owner, guest.deviceId, await acceptedHistory(edit, owner))
  const survivor = await refresh(phone, rotated.directory!)
  for (const state of [earlier, later]) {
    const merged = await sync(rotated, edit, survivor, await upgradePeer(state, survivor))
    const view = await projectPeer(merged, rotated)
    assert.deepEqual(view.snapshot.retractedIds, state === earlier ? [] : [original.entryId])
    assert.equal(view.snapshot.entries[0]?.values.note, state === earlier ? 'edit' : undefined)
  }
})

test('existing journals retain a signed manual retry after upgrade', async () => {
  const doc = openPeer(base, accountId)
  const sign = await writer(owner)
  const other = await writer(guest)
  const previous = { ...original, values: { note: 'a' } }
  const version = JSON.stringify([
    1,
    ['entry:' + original.entryId, 'a'],
    ['goal:' + original.goalId, start.id],
  ])
  messages(doc).push([
    await other({ operation: correction('a'), parents: [first.id], before: [first.id] }),
    await sign({ operation: correction('b'), parents: [first.id], before: [first.id] }),
    await sign({
      operation: {
        id: 'retry',
        change: { kind: 'correct', previous, entry: { ...original, values: { note: 'b' } } },
      },
      resolution: { action: 'retry', id: 'b', version },
      parents: ['a', 'b'],
      before: ['a'],
    }),
  ])
  const view = await projectPeer(savePeer(doc, accountId), guest)
  assert.equal(view.operations.at(-1)?.id, 'retry')
  assert.equal(view.snapshot.entries[0].values.note, 'b')
})

test('a losing batch contributes no partial changes, and an invalid timestamp cannot win', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10 })
  const batch: Operation = {
    id: 'batch',
    change: {
      kind: 'batch',
      changes: [
        { kind: 'log', entry: { ...original, entryId: 'another' } },
        { kind: 'retract', previous: original },
      ],
    },
  }
  const earlier = await addLocal(base, owner, batch)
  t.mock.timers.tick(1)
  const latest = await addLocal(base, guest, correction('last'))
  const doc = openPeer(await sync(owner, earlier, guest, latest), accountId)
  const sign = await writer(owner)
  messages(doc).push([
    await sign({
      operation: correction('bad-time'),
      editedAt: Number.MAX_SAFE_INTEGER + 1,
      parents: [first.id],
      before: [first.id],
    }),
  ])
  const view = await projectPeer(savePeer(doc, accountId), guest)
  assert.equal(view.unreadable, 1)
  assert.deepEqual(view.operations, [start, first, correction('last')])
  assert.equal(view.snapshot.entries.length, 1)
})

test('untimed edits use owner and device ties, with operation ID last for a single device', async () => {
  const doc = openPeer(base, accountId)
  const sign = await writer(owner)
  const other = await writer(guest)
  const expected = { parents: [first.id], before: [first.id] }
  messages(doc).push([
    await other({ ...expected, operation: correction('a') }),
    await sign({ ...expected, operation: correction('z') }),
    await sign({ ...expected, operation: correction('y') }),
  ])
  const view = await projectPeer(savePeer(doc, accountId), guest)
  assert.equal(view.snapshot.entries[0].values.note, 'y')
})

test('backup validation rejects malformed metadata, changes and nested batches before replay', async () => {
  const archive = {
    format: 'habit-backup-v2',
    accountId,
    timeZone: 'UTC',
    savedAt: new Date().toISOString(),
    operations: [start],
  }
  for (const invalid of [
    { savedAt: 'yesterday' },
    { operations: [null] },
    { operations: [start, start] },
    { operations: [{ id: 'bad', change: { kind: 'log' } }] },
    { operations: [{ id: 'bad', change: { kind: 'batch', changes: [{ kind: 'batch', changes: [] }] } }] },
  ])
    await assert.rejects(readBackup(JSON.stringify({ ...archive, ...invalid })), /Invalid Habit backup/)
})

test('file backups preserve accepted corrections, retractions and the home zone without old identities', async () => {
  const extra = logCheck(goal, task, date).entries[0]
  const peer = await addLocals(base, guest, [
    correction('edited'),
    { id: 'log-extra', change: { kind: 'log', entry: extra } },
    { id: 'undo-extra', change: { kind: 'retract', previous: extra } },
  ])
  const archive = await verifiedArchive({ peer, profile: guest }, new Date().toISOString())
  const key = newRecoveryKey()
  const file = exportBackup(archive)
  assert.deepEqual(JSON.parse(file), { format: 'habit-backup-v2', ...archive })
  await assert.rejects(readBackup(file.slice(0, -12)), /Invalid Habit backup/)
  await assert.rejects(readBackup(JSON.stringify(archive)), /format/)
  await assert.rejects(readBackup(exportBackup({ ...archive, operations: [first] })))
  await assert.rejects(readBackup(exportBackup({ ...archive, operations: [start, start] })))
  const legacy = await protect(key, 'habit-backup-v1', archive)
  await assert.rejects(readBackup(legacy, newRecoveryKey()), /unlock/)
  assert.equal((await readBackup(legacy, key)).entryCount, 1)
  const { state } = await readBackup(file)
  const view = await projectPeer(state.peer, state.profile)
  assert.equal(view.snapshot.timeZone, 'UTC')
  assert.equal(view.snapshot.entries[0].values.note, 'edited')
  assert.deepEqual(view.snapshot.retractedIds, [extra.entryId])
  assert.equal(view.snapshot.entries[0].accountId, state.profile.accountId)
  assert.equal(view.snapshot.revisions.length, 1)
  assert.equal(state.profile.members.length, 1)
  assert.equal(state.lastSync, undefined)
  assert.deepEqual(state.pending, [])
  const doc = openPeer(peer, accountId)
  const sign = await writer(owner)
  messages(doc).push([
    await sign({ operation: correction('missing-parent'), before: ['unknown'], parents: ['unknown'] }),
  ])
  await assert.rejects(
    verifiedArchive({ peer: savePeer(doc, accountId), profile: owner }, archive.savedAt),
    /verified/,
  )
})

test('a warm journal verifies only unseen remote ciphertext and isolates returned views', async (t) => {
  const journal = new PeerJournal()
  const remote = await addLocal(base, guest, logCheck(goal, task, date).lastOperation!)
  const decrypt = t.mock.method(crypto.subtle, 'decrypt')
  const verify = t.mock.method(crypto.subtle, 'verify')
  const view = await journal.project(base, owner)
  assert.equal(decrypt.mock.callCount(), 2)
  assert.equal(verify.mock.callCount(), 2)
  view.operations.pop()
  view.snapshot.entries.length = 0
  const local = await journal.add(base, owner, [logCheck(goal, task, date).lastOperation!])
  const after = await journal.project(local, owner)
  assert.equal(after.operations.length, 3)
  assert.equal(after.snapshot.entries.length, 2)
  assert.equal(decrypt.mock.callCount(), 2)
  assert.equal(verify.mock.callCount(), 2)
  const merged = await sync(owner, local, guest, remote)
  const result = await journal.project(merged, owner)
  assert.equal(decrypt.mock.callCount(), 3)
  assert.equal(verify.mock.callCount(), 3)
  assert.deepEqual(result, await projectPeer(merged, owner))
})

test('failed batches and uncommitted edits do not contaminate the persisted replica', async () => {
  const journal = new PeerJournal()
  const expected = await journal.project(base, owner)
  const op = logCheck(goal, task, date).lastOperation!
  await assert.rejects(journal.add(base, owner, [op, { ...op, id: start.id }]), /already in use/)
  assert.deepEqual(await journal.project(base, owner), expected)
  await journal.add(base, owner, [op])
  assert.deepEqual(await journal.project(base, owner), expected)
  await assert.rejects(journal.project(base, relay), /decrypt/)
})

test('a new key epoch invalidates prior grants and subsequent local edits reuse the new projection', async (t) => {
  const journal = new PeerJournal()
  const stale = await addLocal(base, guest, correction('revoked'))
  await journal.project(stale, owner)
  const rotated = await revoke(owner, guest.deviceId, await acceptedHistory(base, owner))
  assert.deepEqual(await journal.project(stale, rotated), await projectPeer(base, rotated))
  await journal.project(base, rotated)
  const decrypt = t.mock.method(crypto.subtle, 'decrypt')
  const updated = await journal.add(base, rotated, [correction('new')])
  const view = await journal.project(updated, rotated)
  assert.equal(decrypt.mock.callCount(), 0)
  assert.deepEqual(view, await projectPeer(updated, rotated))
})

test('incremental storage restores consecutive local edits and merged remote history', async () => {
  const journal = new PeerJournal()
  const empty = emptyPeer()
  const goalOnly = await journal.add(empty, owner, [start])
  const chunks = [peerDelta(empty, goalOnly)]
  const logged = await journal.add(goalOnly, owner, [first])
  chunks.push(peerDelta(goalOnly, logged))
  const corrected = await journal.add(logged, owner, [correction('local')])
  chunks.push(peerDelta(logged, corrected))
  assert.deepEqual(restorePeer(accountId, chunks), corrected)
  assert.deepEqual(restorePeer(accountId, chunks.slice(0, 1)), goalOnly)
  assert.deepEqual(restorePeer(accountId, chunks.slice(0, 2)), logged)
  const other = await addLocal(logged, guest, logCheck(goal, task, date).lastOperation!)
  const merged = await sync(owner, corrected, guest, other)
  const remoteDelta = peerDelta(corrected, merged)
  assert.ok(remoteDelta.length > 0 && remoteDelta.length < merged.update.length)
  chunks.push(remoteDelta)
  const restored = restorePeer(accountId, chunks)
  assert.deepEqual(restored, merged)
  assert.equal(peerDelta(merged, restored), '')
  assert.equal((await projectPeer(restored, owner)).snapshot.entries.length, 2)
  assert.throws(() => restorePeer(accountId, chunks.slice(1)), /Incomplete/)
})

test('a local checkpoint resumes a linear tail without verifying the prefix and can roll forward', async (t) => {
  const source = new PeerJournal()
  await source.project(base, owner)
  const saved = JSON.parse(JSON.stringify(source.checkpoint(base, owner)))
  const edited = await source.add(base, owner, [correction('resumed')])
  const delta = peerDelta(base, edited)
  const expected = await projectPeer(edited, owner)
  const decrypt = t.mock.method(crypto.subtle, 'decrypt')
  const verify = t.mock.method(crypto.subtle, 'verify')
  const journal = new PeerJournal()
  const state = await journal.resume(owner, saved, [delta])
  assert.deepEqual(await journal.project(state, owner), expected)
  assert.equal(decrypt.mock.callCount(), 1)
  assert.equal(verify.mock.callCount(), 1)
  const added = await journal.add(state, owner, [logCheck(goal, task, date).lastOperation!])
  const next = JSON.parse(JSON.stringify(journal.checkpoint(added, owner)))
  const restarted = new PeerJournal()
  const latest = await restarted.resume(owner, next, [])
  assert.equal(decrypt.mock.callCount(), 1)
  assert.equal(verify.mock.callCount(), 1)
  assert.deepEqual(latest, added)
  assert.deepEqual(await restarted.project(latest, owner), await projectPeer(added, owner))
  assert.deepEqual(state, edited)
  await assert.rejects(restarted.resume(guest, saved, []), /Incompatible/)
  const rotated = await revoke(owner, guest.deviceId, await acceptedHistory(base, owner))
  await assert.rejects(restarted.resume(rotated, saved, []), /Incompatible/)
})

test('a post-checkpoint fork reorders earlier corrections and preserves the winner across restart', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const local = await addLocal(base, owner, correction('old'))
  const journal = new PeerJournal()
  await journal.project(local, owner)
  const saved = JSON.parse(JSON.stringify(journal.checkpoint(local, owner)))
  t.mock.timers.tick(1)
  const remote = await addLocal(base, guest, correction('winner'))
  const merged = await sync(owner, local, guest, remote)
  const expected = await projectPeer(merged, owner)
  const verify = t.mock.method(crypto.subtle, 'verify')
  const restarted = new PeerJournal()
  const state = await restarted.resume(owner, saved, [peerDelta(local, merged)])
  assert.deepEqual(await restarted.project(state, owner), expected)
  assert.equal(expected.snapshot.entries[0].values.note, 'winner')
  const again = JSON.parse(JSON.stringify(restarted.checkpoint(state, owner)))
  const next = await journal.resume(owner, again, [])
  assert.deepEqual(await journal.project(next, owner), expected)
  assert.equal(verify.mock.callCount(), 1)
})

for (const scenario of ['log first', 'edit first', 'incompatible', 'tie']) {
  test('offline goal reconciliation: ' + scenario, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date) })
    const unused = await addLocal(emptyPeer(), owner, start)
    const revision = structuredClone(goal.revisions[0])
    revision.revisionId = 'fallback'
    revision.items[0].target.test = { op: 'atLeast', value: 4 }
    if (scenario === 'incompatible') revision.items[0].itemId = 'new-item'
    const edit: Operation = {
      id: 'change',
      change: { kind: 'edit', revision, previousId: task.revisionId, replace: true, today: date },
    }
    const editFirst = scenario !== 'log first'
    const a = await addLocal(unused, owner, editFirst ? edit : first)
    if (scenario !== 'tie') t.mock.timers.tick(100)
    const b = await addLocal(unused, guest, editFirst ? first : edit)
    const merged = await sync(owner, a, guest, b)
    const { snapshot, operations } = await projectPeer(merged, guest)
    assert.equal(operations.length, 3)
    assert.deepEqual(snapshot.entries, [original])
    const current = dayView(snapshot, date).daily[0]
    assert.equal(current.entries.length, 1)
    assert.equal(current.target, scenario === 'edit first' ? 4 : 2)
    assert.equal(snapshot.revisions.length, scenario === 'edit first' ? 1 : 2)
    assert.equal(dayView(snapshot, '2027-01-05').daily[0].target, 4)
    const restored = await readBackup(
      exportBackup(await verifiedArchive({ profile: owner, peer: merged }, new Date().toISOString())),
    )
    const view = await projectPeer(restored.state.peer, restored.state.profile)
    assert.equal(dayView(view.snapshot, date).daily[0].score, current.score)
    assert.equal(view.snapshot.entries.length, 1)
  })
}

test('a split preserves later check-ins from the editing branch and their corrections', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date) })
  const unused = await addLocal(emptyPeer(), owner, start)
  const a = await addLocal(unused, guest, first)
  t.mock.timers.tick(100)
  const revision = structuredClone(goal.revisions[0])
  revision.revisionId = 'split'
  revision.items[0].target.test = { op: 'atLeast', value: 4 }
  const edit: Operation = {
    id: 'edit',
    change: { kind: 'edit', revision, previousId: task.revisionId, replace: true, today: date },
  }
  const next = '2027-01-05'
  const later = { ...original, activityDate: next, windowStart: next, entryId: 'later' }
  const b = await addLocals(unused, owner, [
    edit,
    { id: 'later', change: { kind: 'log', entry: later } },
    {
      id: 'correct',
      change: { kind: 'correct', previous: later, entry: { ...later, values: { note: 'corrected' } } },
    },
  ])
  const merged = await sync(owner, b, guest, a)
  const { snapshot } = await projectPeer(merged, guest)
  assert.equal(snapshot.entries.length, 2)
  assert.equal(dayView(snapshot, next).daily[0].entries[0].values.note, 'corrected')
  assert.equal(dayView(snapshot, next).daily[0].score, 0.25)
})

test('incompatible logs on both sides of an offline edit remain visible', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date) })
  const unused = await addLocal(emptyPeer(), owner, start)
  const revision = structuredClone(goal.revisions[0])
  revision.revisionId = 'split'
  revision.items[0].itemId = 'replacement'
  const edit: Operation = {
    id: 'edit',
    change: { kind: 'edit', revision, previousId: task.revisionId, replace: true, today: date },
  }
  const later = { ...original, itemId: 'replacement', entryId: 'later' }
  const b = await addLocals(unused, owner, [edit, { id: 'later', change: { kind: 'log', entry: later } }])
  t.mock.timers.tick(100)
  const a = await addLocal(unused, guest, first)
  const merged = await sync(owner, b, guest, a)
  const view = await projectPeer(merged, guest)
  assert.deepEqual(view.snapshot.entries, [original])
  assert.deepEqual(view.unmatched, [later])
})

test('a concurrent rename survives a rule replacement on another device', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date) })
  const unused = await addLocal(emptyPeer(), owner, start)
  const revision = structuredClone(goal.revisions[0])
  revision.revisionId = 'replacement'
  revision.items[0].target.test = { op: 'atLeast', value: 5 }
  const edit: Operation = {
    id: 'update',
    change: { kind: 'edit', revision, previousId: task.revisionId, replace: true, today: date },
  }
  const a = await addLocal(unused, owner, edit)
  t.mock.timers.tick(100)
  const b = await addLocal(unused, guest, {
    id: 'rename',
    change: { kind: 'appearance', goalId: task.goalId, patch: { title: 'Brush', emoji: '🦷' } },
  })
  const merged = await sync(owner, a, guest, b)
  const { snapshot } = await projectPeer(merged, guest)
  assert.equal(snapshot.revisions.length, 1)
  const updated = dayView(snapshot, date).daily[0]
  assert.equal(updated.title, 'Brush')
  assert.equal(updated.label, 'Brush')
  assert.equal(updated.emoji, '🦷')
  assert.equal(updated.target, 5)
})

test('a scheduled rule change keeps an incompatible offline reading visible after checkpoint resume', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date) })
  const tomorrow = '2027-01-05'
  const revision = structuredClone(goal.revisions[0])
  revision.revisionId = 'scheduled'
  revision.effectiveFrom = tomorrow
  revision.items[0].itemId = 'replacement'
  const edit: Operation = {
    id: 'schedule',
    change: { kind: 'edit', revision, previousId: task.revisionId, replace: false, today: date },
  }
  const offline = { ...original, activityDate: tomorrow, windowStart: tomorrow, entryId: 'offline' }
  const local = { ...offline, revisionId: revision.revisionId, itemId: 'replacement', entryId: 'local' }
  const remote = await addLocal(base, guest, { id: 'offline', change: { kind: 'log', entry: offline } })
  t.mock.timers.tick(100)
  const edited = await addLocals(base, owner, [edit, { id: 'local', change: { kind: 'log', entry: local } }])
  const journal = new PeerJournal()
  await journal.project(edited, owner)
  const saved = JSON.parse(JSON.stringify(journal.checkpoint(edited, owner)))
  const merged = await sync(owner, edited, guest, remote)
  const resumed = new PeerJournal()
  const state = await resumed.resume(owner, saved, [peerDelta(edited, merged)])
  const view = await resumed.project(state, owner)
  assert.deepEqual(view, await projectPeer(merged, owner))
  assert.deepEqual(view.snapshot.entries, [original, local])
  assert.deepEqual(view.unmatched, [offline])
  const archive = await verifiedArchive({ profile: owner, peer: merged }, new Date().toISOString())
  assert.deepEqual(
    archive.operations.map((op) => op.id),
    [start.id, first.id, edit.id, 'local'],
  )
})

test('checkpoints from before goal edits were understood require a fresh journal replay', async () => {
  const journal = new PeerJournal()
  await journal.project(base, owner)
  const saved = JSON.parse(JSON.stringify(journal.checkpoint(base, owner)))
  saved.version = 1
  await assert.rejects(journal.resume(owner, saved, []), /Incompatible journal checkpoint/)
})

test('competing replacements of the same unused revision expose the displaced reading', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(date) })
  const unused = await addLocal(emptyPeer(), owner, start)
  function branch(profile: Profile, id: string) {
    const revision = structuredClone(goal.revisions[0])
    revision.revisionId = id
    revision.items[0].itemId = id
    const entry = { ...original, itemId: id, entryId: id }
    return addLocals(unused, profile, [
      {
        id: 'edit-' + id,
        change: { kind: 'edit', revision, previousId: task.revisionId, replace: true, today: date },
      },
      { id: 'log-' + id, change: { kind: 'log', entry } },
    ])
  }
  const a = await branch(owner, 'a')
  t.mock.timers.tick(100)
  const b = await branch(guest, 'b')
  const merged = await sync(owner, a, guest, b)
  const { snapshot, unmatched } = await projectPeer(merged, owner)
  assert.equal(snapshot.entries.length, 1)
  assert.deepEqual([...snapshot.entries, ...unmatched].map((entry) => entry.entryId).sort(), ['a', 'b'])
})

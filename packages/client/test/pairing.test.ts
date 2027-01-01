import { CompactEncrypt, importJWK } from 'jose'
import { sign } from '../src/pairing.ts'
import { actions } from '../src/actions.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  admit,
  requireCapability,
  removeDevice,
  sponsor,
  enroll,
  synchronize,
  approve,
  authenticate,
  createOwner,
  endpoint,
  enableRecovery,
  newRecoveryKey,
  serveBackup,
  recoverBackup,
  projectPeer,
  initialize,
  createCountGoal,
  createSnapshot,
  dayView,
  logCheck,
  emptyPeer,
  recoveryRoom,
  recoveryChannel,
  enrollment,
  join,
  member,
  pairingCode,
  pairingQR,
  readPairingQR,
  pairingRoom,
  refresh,
  revoke,
  type Channel,
  type Review,
  type Installation,
} from '../src/index.ts'

test('a QR invitation can only supply a valid Habit code', () => {
  const code = pairingCode()
  const payload = pairingQR(code)
  assert.equal(readPairingQR(payload), code)
  for (const input of [
    code,
    'https://foreign.example/' + payload,
    payload + '?',
    payload + '\n',
    payload.slice(1),
    payload.slice(0, -1),
  ]) {
    assert.equal(readPairingQR(input), undefined)
  }
  assert.throws(() => pairingQR('wrong'))
})

function channels(): [Channel, Channel] {
  const pipe = () => {
    const queue: string[] = []
    let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
    let closed = false
    return {
      send(message: string) {
        if (closed) throw new Error('Closed')
        if (!waiting) {
          queue.push(message)
          return
        }
        waiting.resolve(message)
        waiting = undefined
      },
      async receive() {
        if (queue.length) return queue.shift()!
        if (closed) throw new Error('Closed')
        waiting = Promise.withResolvers<string>()
        return waiting.promise
      },
      close() {
        closed = true
        waiting?.reject(new Error('Closed'))
      },
    }
  }
  const a = pipe(),
    b = pipe()
  const close = () => {
    a.close()
    b.close()
  }
  const binding = crypto.randomUUID()
  return [
    { binding, send: a.send, receive: b.receive, close },
    { binding, send: b.send, receive: a.receive, close },
  ]
}
const owner = () => createOwner('house', 'America/Los_Angeles', 'Phone')
const ok: Review = async () => true
const save = async () => {}
async function paired() {
  const original = await owner()
  const keys = await enrollment('Reader', 'read')
  const [a, b] = channels()
  const codes: string[] = []
  const confirm: Review = async (info) => {
    codes.push(info.comparison)
    return true
  }
  const [phone, reader] = await Promise.all([
    approve(a, original, confirm, save),
    join(b, keys, confirm, save),
  ])
  assert.equal(codes.length, 2)
  assert.equal(codes[0], codes[1])
  assert.equal(reader.secret, phone.secret)
  assert.deepEqual(member(reader).device.capabilities, ['sync', 'decrypt'])
  return { phone, reader }
}
test('pairing uses a fresh opaque room and a secure signaling origin', async () => {
  const code = pairingCode()
  assert.notEqual(code, pairingCode())
  const room = await pairingRoom(code)
  assert.notEqual(code, room)
  assert.equal(endpoint('https://habit.example', room), 'wss://habit.example/signal/' + room)
  assert.throws(() => endpoint('http://habit.example', room))
  assert.throws(() => endpoint('https://foo@habit.example', room))
  await assert.rejects(pairingRoom('wrong'))
})
test('approval is required on both displays before a membership is saved', async () => {
  const phone = await owner()
  const keys = await enrollment('Laptop', 'log')
  for (const acceptOwner of [true, false]) {
    const [a, b] = channels()
    let writes = 0
    const record = async () => {
      writes++
    }
    const result = await Promise.allSettled([
      approve(a, phone, async () => acceptOwner, record).finally(a.close),
      join(b, keys, async () => !acceptOwner, record).finally(b.close),
    ])
    assert.ok(result.every((r) => r.status === 'rejected'))
    assert.equal(writes, 0)
  }
})
test('different pairing channel bindings fail before a comparison or key transfer', async () => {
  const [a, b] = channels()
  b.binding = 'different'
  const phone = await owner()
  const keys = await enrollment('Reader', 'read')
  const comparison = async () => assert.fail('Should not reach approval')
  const sponsor = approve(a, phone, comparison, save).finally(a.close)
  await assert.rejects(join(b, keys, comparison, save).finally(b.close), /Wrong pairing session/)
  await assert.rejects(sponsor, /Closed/)
})
test('only the original owner can admit peers, and stale lists cannot reverse a revocation', async () => {
  const { phone, reader } = await paired()
  const keys = await enrollment('Other', 'log')
  await assert.rejects(admit(reader, keys.public, keys.label, 'log'))
  const next = await revoke(phone, reader.deviceId, [])
  assert.notEqual(next.secret, phone.secret)
  assert.equal(await refresh(next, phone.directory!), next)
  await assert.rejects(refresh(reader, next.directory!))
  await assert.rejects(refresh(reader, (await owner()).directory!))
  const [a, b] = channels()
  const incoming = authenticate(a, next).finally(a.close)
  const revoked = authenticate(b, reader, next.deviceId).finally(b.close)
  assert.ok((await Promise.allSettled([incoming, revoked])).every((r) => r.status === 'rejected'))
})
test('device proofs are bound to the live connection and intended destination', async () => {
  const { phone, reader } = await paired()
  const [a, b] = channels()
  let proof = ''
  const listener = authenticate(
    {
      ...a,
      send(value) {
        proof ||= value
        a.send(value)
      },
    },
    phone,
  )
  await authenticate(b, reader, phone.deviceId)
  await listener
  const [other] = channels()
  await assert.rejects(
    authenticate({ ...other, receive: async () => proof }, reader, phone.deviceId),
    /proof mismatch/,
  )
  await assert.rejects(
    authenticate({ ...other, receive: async () => proof }, reader, reader.deviceId),
    /Unexpected device/,
  )
  await assert.rejects(approve(other, reader, ok, save))
})

test('a live listener only accepts the paired device expected in its room', async () => {
  const { phone, reader } = await paired()
  const [a, b] = channels()
  const listener = authenticate(a, phone, undefined, crypto.randomUUID()).finally(a.close)
  const caller = authenticate(b, reader, phone.deviceId).finally(b.close)
  await Promise.all([assert.rejects(listener, /Unexpected device/), assert.rejects(caller, /Closed/)])
})

test('recovery from a sync-only peer is read-only, channel-bound and does not disclose keys', async () => {
  const date = '2027-01-04'
  const goal = createCountGoal(createSnapshot('house', 'UTC'), {
    title: 'Private',
    target: 1,
    emoji: '🪥',
    start: date,
    weekly: false,
  })
  const note = 'Long private note'.repeat(1800)
  const saved = logCheck(goal, dayView(goal, date).daily[0], date, { note })
  const start = await initialize('house', 'UTC', [goal.lastOperation!, saved.lastOperation!], 'Phone')
  const key = start.profile.recoveryKey!
  const [a, b] = channels()
  const keys = await enrollment('Storage', 'sync')
  const [approved, storage] = await Promise.all([
    approve(a, start.profile, ok, save),
    join(b, keys, ok, save),
  ])
  const id = storage.deviceId
  const replica = { ...start, profile: storage, lastSync: new Date().toISOString() }
  const original = JSON.stringify(replica)
  assert.ok(
    !original.includes(key) &&
      !original.includes(approved.secret!) &&
      !original.includes(approved.signing.d!),
  )
  assert.equal(storage.recoveryKey, undefined)
  assert.equal(storage.secret, undefined)
  assert.throws(() => recoveryRoom('not-an-id'))
  assert.notEqual(recoveryRoom(id), id)
  await assert.rejects(serveBackup(start, channels()[0]), /sync-only/)
  for (const scenario of ['wrong-key', 'other-channel', 'wrong-peer', 'valid']) {
    const [server, client] = channels()
    const outbound: string[] = []
    const serve = serveBackup(replica, {
      ...server,
      send(frame) {
        assert.ok(frame.length <= 12000)
        outbound.push(frame)
        server.send(frame)
      },
    }).finally(server.close)
    const restore = recoverBackup(
      scenario === 'wrong-peer' ? crypto.randomUUID() : id,
      scenario === 'wrong-key' ? newRecoveryKey() : key,
      {
        ...client,
        binding: scenario === 'other-channel' ? 'other' : client.binding,
        send(frame) {
          assert.ok(!frame.includes(key))
          client.send(frame)
        },
      },
    ).finally(client.close)
    const [sent, received] = await Promise.allSettled([serve, restore])
    assert.equal(JSON.stringify(replica), original)
    if (scenario !== 'valid') {
      assert.equal(sent.status, 'rejected')
      assert.equal(received.status, 'rejected')
      assert.ok(!outbound.join('').includes(storage.directory!))
      assert.ok(!outbound.join('').includes(replica.peer.update))
      continue
    }
    assert.equal(sent.status, 'fulfilled')
    assert.ok(received.status === 'fulfilled')
    const { state } = received.value
    assert.notEqual(state.profile.accountId, approved.accountId)
    assert.notEqual(state.profile.signing.d, approved.signing.d)
    assert.notEqual(state.profile.secret, approved.secret)
    assert.notEqual(state.profile.recoveryKey, key)
    assert.equal(state.profile.ownerId, state.profile.deviceId)
    assert.equal(state.profile.members.length, 1)
    assert.equal((await projectPeer(state.peer, state.profile)).snapshot.entries[0].values.note, note)
    assert.ok(!outbound.join('').includes(note))
  }
})

test('existing owners can enable recovery without adding another device or sharing the key', async () => {
  const [a, b] = channels()
  const original = await owner()
  const keys = await enrollment('Storage', 'sync')
  const [phone, storage] = await Promise.all([approve(a, original, ok, save), join(b, keys, ok, save)])
  const [server, client] = channels()
  const serving = serveBackup(
    { profile: storage, peer: emptyPeer(), automatic: true, pending: [], lastSync: new Date().toISOString() },
    server,
  )
  await assert.rejects(recoverBackup(storage.deviceId, newRecoveryKey(), client), /No recovery data/)
  await serving
  const key = newRecoveryKey()
  await assert.rejects(enableRecovery(storage, key), /owner/)
  const enabled = await enableRecovery(phone, key)
  assert.equal(enabled.members.length, phone.members.length)
  assert.deepEqual(await enableRecovery(enabled, key), enabled)
  const updated = await refresh(storage, enabled.directory!)
  assert.equal(updated.recoveryKey, undefined)
  assert.equal(updated.secret, undefined)
  assert.ok(!updated.directory!.includes(key))
})

test('temporary agents have owner-signed deadlines and expire without erasing accepted edits', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  const initial = await initialize('house', 'UTC', [], 'Phone')
  for (const durationMinutes of [undefined, 0, -1, 1.5, 1441])
    await assert.rejects(enrollment('Bad request', 'edit', { kind: 'agent', durationMinutes }))
  const keys = await enrollment('Agent', 'edit', { kind: 'agent', durationMinutes: 60 })
  const [a, b] = channels()
  const code = pairingCode()
  const [phone, agent] = await Promise.all([
    sponsor(
      initial,
      a,
      async (request) => {
        assert.equal(request.kind, 'agent')
        assert.equal(request.durationMinutes, 60)
        return { durationMinutes: 5 }
      },
      save,
      code,
    ),
    enroll(keys, b, ok, save, code),
  ])
  const device = member(agent.profile).device
  assert.equal(device.expiresAt, new Date(now + 300000).toISOString())
  assert.deepEqual(member(phone.profile, device.deviceId).device, device)
  let edited: Installation = agent
  const local = await actions(agent, async (next) => {
    edited = next
  })
  await local.create({ title: 'Walk', repeat: 'daily', key: 'walk' })
  const [c, d] = channels()
  const [synced] = await Promise.all([
    synchronize(phone, c, save, device.deviceId),
    synchronize(edited, d, save),
  ])
  t.mock.timers.tick(300000)
  await assert.rejects(actions(edited, save), /lacks decrypt/)
  const [e] = channels()
  await assert.rejects(authenticate(e, edited.profile), /lacks sync/)
  assert.throws(() => requireCapability(member(synced.profile, device.deviceId).device, 'house', 'sync'))
  assert.equal((await projectPeer(synced.peer, synced.profile)).operations.length, 1)
  const rotated = await removeDevice(synced, device.deviceId)
  assert.notEqual(rotated.profile.secret, synced.profile.secret)
  assert.equal((await projectPeer(rotated.peer, rotated.profile)).operations.length, 1)
})

test('temporary enrollment stops before sending a request to a legacy owner', async () => {
  const keys = await enrollment('Agent', 'read', { kind: 'agent', durationMinutes: 60 })
  const [a, b] = channels()
  a.send(JSON.stringify({ binding: a.binding }))
  await assert.rejects(join(b, keys, ok, save), /Update the owner device/)
  a.close()
  await assert.rejects(a.receive(), /Closed/)
})

test('one-code agent pairing requires the same code and owner approval before saving', async () => {
  const phone = await owner()
  for (const scenario of ['different code', 'changed request', 'denied', 'disconnected']) {
    const [a, b] = channels()
    const keys = await enrollment('Assistant', 'edit', { kind: 'agent', durationMinutes: 60 })
    const code = pairingCode()
    let reviews = 0
    let writes = 0
    const record = async () => {
      writes++
    }
    if (scenario === 'changed request') {
      const send = b.send
      b.send = (message) => send(message.replace('"access":"edit"', '"access":"read"'))
    }
    const results = await Promise.allSettled([
      approve(
        a,
        phone,
        async () => {
          reviews++
          if (scenario === 'disconnected') b.close()
          return scenario !== 'denied'
        },
        record,
        code,
      ).finally(a.close),
      join(
        b,
        keys,
        async () => assert.fail('unexpected terminal prompt'),
        record,
        scenario === 'different code' ? pairingCode() : code,
      ).finally(b.close),
    ])
    assert.ok(
      results.every((r) => r.status === 'rejected'),
      scenario,
    )
    assert.equal(reviews, scenario === 'denied' || scenario === 'disconnected' ? 1 : 0, scenario)
    assert.equal(writes, 0, scenario)
  }
})

test('large cutoffs are shared once across readers and recovery and retain exact hashes', async () => {
  const { phone, reader } = await paired()
  const temporary = await enrollment('Agent', 'edit')
  const storage = await enrollment('Storage', 'sync')
  let profile = await enableRecovery(phone, newRecoveryKey())
  profile = await admit(profile, storage.public, storage.label, storage.access)
  profile = await admit(profile, temporary.public, temporary.label, temporary.access)
  const hashes = Array.from({ length: 16000 }, () =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
  )
  profile = await revoke(profile, temporary.public.deviceId, hashes)
  const length = profile.directory!.length
  assert.ok(length > 1024 * 1024)
  const extra = await enrollment('Another reader', 'read')
  profile = await admit(profile, extra.public, extra.label, extra.access)
  assert.ok(profile.directory!.length - length < 3000)
  const next = await refresh(reader, profile.directory!)
  assert.deepEqual(next.history?.[0].accepted, hashes)
  assert.ok(member(next, temporary.public.deviceId).device.revokedAt)
  assert.ok(!profile.directory!.includes(hashes[0]))
  await assert.rejects(
    admit(profile, temporary.public, temporary.label, temporary.access),
    /Already enrolled/,
  )
})

test('retired agents do not consume active slots, even after 128 sessions', async () => {
  let profile = await owner()
  for (let i = 0; i < 128; i++) {
    const keys = await enrollment('Agent', 'edit', { kind: 'agent', durationMinutes: 60 })
    profile = await admit(profile, keys.public, keys.label, keys.access, keys)
    profile = await revoke(profile, keys.public.deviceId, [])
  }
  const [a, b] = channels()
  const keys = await enrollment('Reader', 'read')
  const [next, reader] = await Promise.all([approve(a, profile, ok, save), join(b, keys, ok, save)])
  assert.equal(reader.members.filter((m) => m.device.revokedAt).length, 128)
  assert.equal(next.epoch, 129)
  const directory = JSON.parse(Buffer.from(next.directory!.split('.')[1], 'base64url').toString())
  assert.equal(directory.members.length, 2)
})

test('a late requester gets the full restore window after matching', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let closed = false
  let deliver!: (data: string) => void
  const original = globalThis.WebSocket
  t.after(() => {
    globalThis.WebSocket = original
  })
  class Socket {
    constructor() {
      deliver = (data) => this.onmessage({ data })
    }
    onmessage!: (event: { data: string }) => void
    send() {}
    close() {
      closed = true
    }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  const pending = recoveryChannel(
    'https://habit.example',
    crypto.randomUUID(),
    false,
    new AbortController().signal,
  )
  t.mock.timers.tick(110000)
  deliver('ready')
  deliver(crypto.randomUUID())
  const channel = await pending
  t.mock.timers.tick(119999)
  assert.equal(closed, false)
  t.mock.timers.tick(1)
  assert.equal(closed, true)
  await assert.rejects(channel.receive(), /unavailable/)
})

test('a storage peer restores verified edits by a former member from the shared archive', async () => {
  const state = await initialize('house', 'UTC', [], 'Phone')
  const [a, b] = channels()
  const editorKeys = await enrollment('Editor', 'edit')
  const [approved, editor] = await Promise.all([
    approve(a, state.profile, ok, save),
    join(b, editorKeys, ok, save),
  ])
  let edited = { ...state, profile: editor }
  const local = await actions(edited, async (next) => {
    edited = next
  })
  await local.create({ title: 'Walk', repeat: 'daily', key: 'walk' })
  const rotated = await removeDevice({ ...edited, profile: approved }, editor.deviceId)
  const [c, d] = channels()
  const storageKeys = await enrollment('Storage', 'sync')
  const [, storage] = await Promise.all([
    approve(c, rotated.profile, ok, save),
    join(d, storageKeys, ok, save),
  ])
  assert.equal(storage.history, undefined)
  assert.equal(storage.secret, undefined)
  const [server, client] = channels()
  const [, restored] = await Promise.all([
    serveBackup({ ...rotated, profile: storage, lastSync: new Date().toISOString() }, server).finally(
      server.close,
    ),
    recoverBackup(storage.deviceId, state.profile.recoveryKey!, client).finally(client.close),
  ])
  const view = await projectPeer(restored.state.peer, restored.state.profile)
  assert.equal(view.operations.length, 1)
  assert.equal(view.snapshot.revisions[0].title, 'Walk')
})

test('a reader upgrades a legacy per-reader history to the shared archive without losing its cutoff', async () => {
  const { phone, reader } = await paired()
  const guest = await enrollment('Guest', 'edit')
  const approved = await admit(phone, guest.public, guest.label, guest.access)
  const rotated = await revoke(approved, guest.public.deviceId, ['old-cutoff'])
  // Build the former wire format independently of the current publisher.
  const { secret, timeZone, history, revision, epoch, ownerId, accountId } = rotated
  const content = new TextEncoder().encode(JSON.stringify({ secret, timeZone, history }))
  const sealed = await new CompactEncrypt(content)
    .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(await importJWK(member(phone, reader.deviceId).receiving!, 'ECDH-ES'))
  const legacy = await sign(phone.signing, 'habit-directory-v1', {
    revision,
    epoch,
    ownerId,
    accountId,
    members: rotated.members.map((m) => ({ ...m, label: '' })),
    packages: { [reader.deviceId]: sealed },
  })
  const previous = await refresh(reader, legacy)
  assert.deepEqual(previous.history, history)
  const next = await enableRecovery({ ...rotated, directory: legacy }, newRecoveryKey())
  const current = await refresh(previous, next.directory!)
  assert.deepEqual(current.history, history)
  assert.deepEqual(member(current, guest.public.deviceId).signing, guest.public.signing)
})

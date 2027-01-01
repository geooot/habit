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
  const [approved, storage] = await Promise.all([
    approve(a, start.profile, ok, save),
    join(b, await enrollment('Storage', 'sync'), ok, save),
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
  const [phone, storage] = await Promise.all([
    approve(a, await owner(), ok, save),
    join(b, await enrollment('Storage', 'sync'), ok, save),
  ])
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

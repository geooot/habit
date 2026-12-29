import assert from 'node:assert/strict'
import test from 'node:test'
import {
  admit,
  approve,
  authenticate,
  createOwner,
  endpoint,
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
test('different WebRTC channel bindings fail before a comparison or key transfer', async () => {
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

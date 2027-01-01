import assert from 'node:assert/strict'
import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { listen } from '../src/server.ts'
import { connect, pairingCode, pairingRoom, approve, join, createOwner, enrollment } from '@habit/client'

// Deliberately join clients even when their room names differ. A relay
// must not have authority to authenticate the endpoints it introduces.
async function relay(t: TestContext, forward = (frame: string, _index: number) => frame) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  t.after(() => {
    for (const peer of server.clients) peer.terminate()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const sockets: WebSocket[] = []
  const paths: string[] = []
  const frames: string[] = []
  server.on('connection', (socket, req) => {
    paths.push(req.url!)
    sockets.push(socket)
    let index = 0
    socket.on('message', (data) => {
      const frame = data.toString()
      frames.push(frame)
      const other = sockets.find((s) => s !== socket)!
      other.send(forward(frame, index++))
    })
    socket.on('close', () => sockets.forEach((s) => s.close()))
    if (sockets.length === 2) for (const peer of sockets) peer.send('ready')
  })
  const url = 'http://127.0.0.1:' + address.port
  const clients = (code: string, second = code, sameRole = false) => {
    const signal = AbortSignal.timeout(5000)
    return [connect(url, code, true, signal), connect(url, second, sameRole, signal)] as const
  }
  return { clients, paths, frames }
}

test('only ephemeral public keys and authenticated ciphertext cross the pairing relay', async (t) => {
  const { clients, paths, frames } = await relay(t)
  const code = pairingCode()
  const [a, b] = await Promise.all(clients(code))
  assert.equal(a.binding, b.binding)
  const owner = await createOwner('private-account', 'America/Los_Angeles', 'Owner')
  const keys = await enrollment('Private Agent', 'edit', { kind: 'agent', durationMinutes: 60 })
  const save = async () => {}
  const [updated, joined] = await Promise.all([
    approve(a, owner, async () => ({ durationMinutes: 15 }), save, code),
    join(b, keys, async () => assert.fail('unexpected second prompt'), save, code),
  ])
  assert.equal(joined.secret, owner.secret)
  assert.equal(joined.directory, updated.directory)
  const path = '/signal/' + (await pairingRoom(code))
  assert.deepEqual(paths, [path, path])
  const wire = JSON.stringify([paths, frames])
  for (const value of [
    code,
    owner.accountId,
    owner.secret!,
    keys.label,
    keys.public.deviceId,
    updated.directory!,
    'confirmed',
    'installed',
  ])
    assert.ok(!wire.includes(value))
  a.close()
  b.close()
})

test('crossed rooms, identical roles and substituted ephemeral keys fail before enrollment', async (t) => {
  const other = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const substitute = Buffer.from(await crypto.subtle.exportKey('raw', other.publicKey)).toString('base64url')
  for (const mode of ['crossed', 'roles', 'substitution']) {
    const { clients, frames } = await relay(t, (frame, index) =>
      mode === 'substitution' && index === 0 ? substitute : frame,
    )
    const code = pairingCode()
    const results = await Promise.allSettled(
      clients(code, mode === 'crossed' ? pairingCode() : code, mode === 'roles'),
    )
    for (const result of results) {
      assert.equal(result.status, 'rejected')
      assert.match(result.reason.message, /verification failed|disconnected/)
    }
    assert.ok(frames.length <= 4)
  }
})

test('a replayed frame fails authentication and closes the channel', async (t) => {
  let prior = ''
  const { clients } = await relay(t, (frame, index) => {
    if (index === 2) prior = frame
    return index === 3 ? prior : frame
  })
  const [a, b] = await Promise.all(clients(pairingCode()))
  await a.send('first')
  assert.equal(await b.receive(), 'first')
  await a.send('second')
  await assert.rejects(b.receive(), /verification failed/)
  await assert.rejects(a.receive(), /disconnected/)
})

test('a recorded confirmation cannot open a new session even with the same code', async (t) => {
  const code = pairingCode()
  let recorded = ''
  const first = await relay(t, (frame, index) => {
    if (index === 1) recorded = frame
    return frame
  })
  const pair = await Promise.all(first.clients(code))
  for (const peer of pair) peer.close()
  const next = await relay(t, (frame, index) => (index === 1 ? recorded : frame))
  const result = await Promise.allSettled(next.clients(code))
  assert.ok(result.every((r) => r.status === 'rejected'))
})

test('a full 4 MiB directory fits through the bounded pairing relay in order', async (t) => {
  const server = await listen()
  t.after(server.close)
  const code = pairingCode()
  const signal = AbortSignal.timeout(10000)
  const [owner, device] = await Promise.all([
    connect(server.url, code, true, signal),
    connect(server.url, code, false, signal),
  ])
  const size = 4 * 1024 * 1024
  for (let offset = 0; offset < size; offset += 12000) {
    await owner.send('x'.repeat(Math.min(12000, size - offset)))
  }
  await owner.send('end.')
  let length = 0
  for (;;) {
    const frame = await device.receive()
    if (frame === 'end.') break
    length += frame.length
  }
  assert.equal(length, size)
  await device.send('installed')
  device.close()
  assert.equal(await owner.receive(), 'installed')
  owner.close()
})

test('cancelling a waiting request stops pairing before approval', async (t) => {
  const server = await listen({ maxRooms: 1 })
  t.after(server.close)
  const controller = new AbortController()
  const code = pairingCode()
  const opened = Promise.withResolvers<void>()
  const pending = connect(server.url, code, false, controller.signal, 5000, opened.resolve)
  await opened.promise
  controller.abort()
  await assert.rejects(pending, /cancelled/)
})

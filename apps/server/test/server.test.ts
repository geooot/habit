import { maxPairFrames } from '@habit/client/mail'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import WebSocket from 'ws'
import { listen } from '../src/server.ts'

const room = 'habit-pair-v2-' + 'a'.repeat(43)
const otherRoom = 'habit-pair-v2-' + 'b'.repeat(43)

async function start(t: TestContext, options?: Parameters<typeof listen>[0]) {
  const server = await listen(options)
  t.after(server.close)
  return {
    url: server.url,
    connect: (id = room, origin?: string) =>
      new WebSocket(server.url.replace('http:', 'ws:') + '/signal/' + id, { origin }),
  }
}

async function receive(peer: WebSocket) {
  const [data, binary] = await once(peer, 'message', { signal: AbortSignal.timeout(3000) })
  assert.equal(binary, false)
  return data.toString()
}

async function pair(connect: Awaited<ReturnType<typeof start>>['connect'], origin?: string) {
  const a = connect(room, origin)
  const b = connect()
  assert.deepEqual(await Promise.all([receive(a), receive(b)]), ['ready', 'ready'])
  return [a, b]
}

test('the server exposes the built PWA and keeps the worker revalidatable', async (t) => {
  const webRoot = await mkdtemp(join(tmpdir(), 'habit-test-'))
  t.after(() => rm(webRoot, { recursive: true, force: true }))
  await mkdir(join(webRoot, 'assets'))
  await writeFile(join(webRoot, 'index.html'), 'Habit')
  await writeFile(join(webRoot, 'sw.js'), 'worker')
  await writeFile(join(webRoot, 'private.json'), 'private')
  await writeFile(join(webRoot, '.hidden.js'), 'private')
  await writeFile(join(webRoot, 'assets', 'app-abc.js'), 'bundle')
  await writeFile(join(webRoot, 'assets', 'titian-abc.jpg'), 'painting')
  const { url } = await start(t, { webRoot })
  const page = await fetch(url)
  assert.equal(await page.text(), 'Habit')
  for (const path of ['/goals', '/progress', '/settings']) {
    assert.equal(await (await fetch(url + path)).text(), 'Habit')
  }
  assert.match(page.headers.get('content-type')!, /text\/html/)
  assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  const worker = await fetch(url + '/sw.js?v=1')
  assert.equal(worker.headers.get('cache-control'), 'no-cache')
  assert.match(worker.headers.get('content-type')!, /javascript/)
  const asset = await fetch(url + '/assets/app-abc.js', { method: 'HEAD' })
  assert.match(asset.headers.get('cache-control')!, /immutable/)
  assert.equal(await asset.text(), '')
  const painting = await fetch(url + '/assets/titian-abc.jpg')
  assert.equal(painting.headers.get('content-type'), 'image/jpeg')
  assert.equal(await painting.text(), 'painting')
  assert.equal((await fetch(url + '/index.html', { method: 'POST' })).status, 405)
  for (const path of [
    '/private.json',
    '/.hidden.js',
    '/.env',
    '/%2e%2e%2findex.html',
    '/signal/' + room,
    '/missing.js',
  ]) {
    assert.equal((await fetch(url + path)).status, 404)
  }
})

test('old Nix cache validators cannot hide a same-size release', async (t) => {
  const webRoot = await mkdtemp(join(tmpdir(), 'habit-test-'))
  t.after(() => rm(webRoot, { recursive: true, force: true }))
  const { url } = await start(t, { webRoot })
  for (const file of ['sw.js', 'index.html', 'habit.mjs', 'habit.mjs.sha256']) {
    await writeFile(join(webRoot, file), 'new')
    await utimes(join(webRoot, file), 1, 1)
    // Previous builds emitted a weak ETag from length and mtime in milliseconds.
    for (const [header, value] of [
      ['If-None-Match', 'W/"3-3e8"'],
      ['If-Modified-Since', new Date(1000).toUTCString()],
    ]) {
      const response = await fetch(url + '/' + file, {
        headers: { [header]: value, 'Cache-Control': 'max-age=0' },
      })
      assert.equal(response.status, 200, file + ' with ' + header)
      assert.equal(await response.text(), 'new')
    }
  }
})

test('a pairing room relays opaque frames in both directions and releases both slots', async (t) => {
  const { url, connect } = await start(t)
  for (let i = 0; i < 2; i++) {
    const [a, b] = await pair(connect, url)
    await assert.rejects(once(connect(), 'open'), /409/)
    for (const size of [87, 30, 16022, 34]) {
      b.send('B'.repeat(size))
      assert.equal(await receive(a), 'B'.repeat(size))
      a.send('A'.repeat(size))
      assert.equal(await receive(b), 'A'.repeat(size))
    }
    const closed = Promise.all([once(a, 'close'), once(b, 'close')])
    a.close()
    await closed
  }
})

test('a TLS proxy preserving Host supports WSS with the same hostname and port', async (t) => {
  const { url } = await start(t)
  const host = 'habit.example:8443'
  const connect = (origin: string) =>
    new WebSocket(url.replace('http:', 'ws:') + '/signal/' + room, {
      origin,
      headers: { Host: host, 'X-Forwarded-Host': 'other.example', 'X-Forwarded-Proto': 'https' },
    })
  for (const foreign of [
    'https://other.example',
    'https://habit.example',
    'https://habit.example:8444',
    'null',
  ]) {
    await assert.rejects(once(connect(foreign), 'open'), /403/)
  }
  await pair(() => connect('https://' + host))
  const { get } = await import('node:http')
  const request = get(url, { headers: { Host: host } })
  const [response] = await once(request, 'response')
  response.resume()
  const policy = response.headers['content-security-policy']
  assert.match(policy, /wss:\/\/habit\.example:8443(?: |;)/)
  assert.doesNotMatch(policy, /other\.example/)
})

test('only native clients or the configured browser origin can join', async (t) => {
  const origin = 'https://habit.example'
  const { url, connect } = await start(t, { origin })
  for (const foreign of ['https://other.example', 'null', url]) {
    await assert.rejects(once(connect(room, foreign), 'open'), /403/)
  }
  for (const id of ['short', room + '/', room + '?x', 'x'.repeat(129)]) {
    await assert.rejects(once(connect(id), 'open'), /404/)
  }
  await pair(connect, origin)
  await assert.rejects(listen({ origin: 'http://habit.example' }), /HTTPS/)
})

test('a lone peer expires, releases its slot, and cannot exhaust more than the room limit', async (t) => {
  const { connect } = await start(t, { maxRooms: 1, roomTtlMs: 150 })
  const first = connect()
  await once(first, 'open')
  const closed = once(first, 'close')
  await assert.rejects(once(connect(otherRoom), 'open'), /503/)
  assert.equal((await closed)[0], 1008)
  await once(connect(otherRoom), 'open')
})

test('the private instance has a bounded WebSocket upgrade rate', async (t) => {
  const { connect } = await start(t, { attemptsPerMinute: 2 })
  await pair(connect)
  await assert.rejects(once(connect(otherRoom), 'open'), /429/)
})

test('only upgrades count toward the room limit', async (t) => {
  const { url, connect } = await start(t, { attemptsPerMinute: 2 })
  assert.equal((await fetch(url + '/signal/' + room)).status, 404)
  assert.equal((await fetch(url + '/llms.txt')).status, 200)
  await assert.rejects(once(new WebSocket(url + '/llms.txt'), 'open'), /404/)
  await assert.rejects(once(connect('agent'), 'open'), /404/)
  await assert.rejects(once(connect(), 'open'), /429/)
  assert.equal((await fetch(url + '/llms.txt')).status, 200)
})

test('pairing rejects malformed, binary, oversized and excess frames', async (t) => {
  const { connect } = await start(t)
  for (const invalid of [
    Buffer.from('A'.repeat(87)),
    'ready',
    'A'.repeat(86),
    '!'.repeat(87),
    'a'.repeat(16385),
  ]) {
    const [a, b] = await pair(connect)
    b.on('message', () => assert.fail('invalid frame reached the other peer'))
    const closed = Promise.all([once(a, 'close'), once(b, 'close')])
    a.send(invalid)
    const [sender, receiver] = await closed
    assert.ok([1008, 1009].includes(sender[0]))
    assert.equal(receiver[0], 1008)
  }
  const [a, b] = await pair(connect)
  a.send('A'.repeat(87))
  await receive(b)
  for (let i = 0; i < maxPairFrames; i++) {
    a.send('B'.repeat(32))
    await receive(b)
  }
  a.send('C'.repeat(32))
  assert.equal((await once(a, 'close'))[0], 1008)
})

test('a peer cannot publish before a match or use the retired protocol', async (t) => {
  const { connect } = await start(t)
  await assert.rejects(once(connect('a'.repeat(43)), 'open'), /404/)
  const lone = connect()
  await once(lone, 'open')
  lone.send('A'.repeat(87))
  assert.equal((await once(lone, 'close'))[0], 1008)
})

test('the agent guide advertises the public CLI URL without trusting forwarded headers', async (t) => {
  const { url } = await start(t)
  const guide = await fetch(url + '/llms.txt?ignored=1')
  const text = await guide.text()
  assert.ok(text.includes('CLI download: ' + url + '/habit.mjs'))
  assert.match(guide.headers.get('content-type')!, /^text\/plain/)
  assert.equal(guide.headers.get('cache-control'), 'no-store')
  const head = await fetch(url + '/llms.txt', { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(text)))
  assert.equal(await head.text(), '')

  const { get } = await import('node:http')
  async function request(base: string, host: string) {
    const req = get(base + '/llms.txt', {
      headers: {
        Host: host,
        'X-Forwarded-Host': 'wrong.example',
        'X-Forwarded-Proto': 'http',
      },
    })
    const [response] = await once(req, 'response')
    const body = await new Response(response).text()
    return { status: response.statusCode, body }
  }
  const proxy = await request(url, 'habit.example:8443')
  assert.ok(proxy.body.includes('CLI download: https://habit.example:8443/habit.mjs'))
  assert.ok((await request(url, '[::1]:8787')).body.includes('http://[::1]:8787/habit.mjs'))
  assert.equal((await request(url, 'bad@host.example')).status, 400)
  const pinned = await start(t, { origin: 'https://public.example:9443' })
  assert.ok(
    (await request(pinned.url, 'internal.example')).body.includes('https://public.example:9443/habit.mjs'),
  )
})

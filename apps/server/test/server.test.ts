import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import WebSocket from 'ws'
import { listen } from '../src/server.ts'

const room = 'test-random_room_1234'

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

test('two peers exchange one offer and one answer, then can rejoin the same room', async (t) => {
  const { url, connect } = await start(t)
  for (let i = 0; i < 2; i++) {
    const [a, b] = await pair(connect, url)
    await assert.rejects(once(connect(), 'open'), /409/)
    const offer = JSON.stringify({ type: 'offer', sdp: 'v=0\r\n' })
    const answer = JSON.stringify({ type: 'answer', sdp: 'v=0\r\n' })
    b.send(offer)
    assert.equal(await receive(a), offer)
    a.send(answer)
    assert.equal(await receive(b), answer)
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
  await assert.rejects(once(connect(room + 'b'), 'open'), /503/)
  assert.equal((await closed)[0], 1008)
  await once(connect(room + 'b'), 'open')
})

test('the private instance has a bounded WebSocket upgrade rate', async (t) => {
  const { connect } = await start(t, { attemptsPerMinute: 2 })
  await pair(connect)
  await assert.rejects(once(connect(room + 'b'), 'open'), /429/)
})

test('only upgrades count toward the shared room and agent limit', async (t) => {
  const { url, connect } = await start(t, { attemptsPerMinute: 2 })
  assert.equal((await fetch(url + '/signal/' + room)).status, 404)
  assert.equal((await fetch(url + '/llms.txt')).status, 200)
  await assert.rejects(once(new WebSocket(url + '/llms.txt'), 'open'), /404/)
  await assert.rejects(once(connect('agent'), 'open'), /403/)
  await assert.rejects(once(connect(), 'open'), /429/)
  assert.equal((await fetch(url + '/llms.txt')).status, 200)
})

test('signaling rejects binary, out-of-order, malformed, oversized and extra data', async (t) => {
  const { connect } = await start(t)
  for (const invalid of [
    Buffer.from('binary'),
    'not JSON',
    JSON.stringify({ type: 'answer', sdp: 'v=0' }),
    JSON.stringify({ type: 'offer', sdp: '' }),
    JSON.stringify({ type: 'offer', sdp: 'v=0', note: 'test' }),
    JSON.stringify({ type: 'journal', sdp: 'v=0' }),
    JSON.stringify({ type: 'offer', sdp: 'a'.repeat(65536) }),
  ]) {
    const [a, b] = await pair(connect)
    b.on('message', () => assert.fail('invalid signal reached the other peer'))
    const closed = Promise.all([once(a, 'close'), once(b, 'close')])
    a.send(invalid)
    const [sender, receiver] = await closed
    assert.ok([1008, 1009].includes(sender[0]))
    assert.equal(receiver[0], 1008)
  }
})

test('a peer cannot answer its own offer or signal before the other peer joins', async (t) => {
  const { connect } = await start(t)
  const lone = connect()
  await once(lone, 'open')
  lone.send(JSON.stringify({ type: 'offer', sdp: 'v=0' }))
  assert.equal((await once(lone, 'close'))[0], 1008)
  const [a, b] = await pair(connect)
  a.send(JSON.stringify({ type: 'offer', sdp: 'v=0' }))
  await receive(b)
  a.send(JSON.stringify({ type: 'answer', sdp: 'v=0' }))
  assert.equal((await once(a, 'close'))[0], 1008)
})

test('browser agent codes are bounded, origin checked, and expire before approval', async (t) => {
  const { url, connect } = await start(t, { maxRooms: 1, agentPairMs: 200 })
  await assert.rejects(once(connect('agent'), 'open'), /403/)
  await assert.rejects(once(connect('agent', 'https://other.example'), 'open'), /403/)
  const browser = connect('agent', url)
  const { code } = JSON.parse(await receive(browser))
  const closed = once(browser, 'close')
  assert.match(code, /^[\w-]{32}$/)
  await assert.rejects(once(connect('agent', url), 'open'), /503/)
  const endpoint = url + '/mcp'
  const headers = { Authorization: 'Bearer ' + code }
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401)
  assert.equal(
    (await fetch(endpoint, { method: 'POST', headers: { ...headers, Origin: 'https://other.example' } }))
      .status,
    403,
  )
  assert.equal((await fetch(endpoint, { headers })).status, 405)
  await closed
  assert.equal((await fetch(endpoint, { headers })).status, 401)
  const second = connect('agent', url)
  assert.notEqual(JSON.parse(await receive(second)).code, code)
  second.send(JSON.stringify({ type: 'approve' }))
  await once(second, 'close')
})

test('only the browser can resume a detached session, even when the relay is full', async (t) => {
  const { url, connect } = await start(t, { maxRooms: 1 })
  const browser = connect('agent', url)
  const { code, secret } = JSON.parse(await receive(browser))
  browser.close()
  await once(browser, 'close')
  const endpoint = new URL('/mcp', url)
  const headers = { Authorization: 'Bearer ' + code }
  const client = new Client({ name: 'Phone', version: '1' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }))
  const blocked = await client.callTool({ name: 'habit_goals', arguments: {} })
  assert.deepEqual(blocked.structuredContent, { error: 'approval_required' })
  await assert.rejects(once(connect('agent/resume', 'https://other.example'), 'open'), /403/)
  async function resume(value: string) {
    const socket = connect('agent/resume', url)
    await once(socket, 'open')
    socket.send(value)
    return socket
  }
  assert.equal((await once(await resume(code), 'close'))[0], 4000)
  const owner = await resume(secret)
  assert.deepEqual(JSON.parse(await receive(owner)), { type: 'review', client: 'Phone' })
  owner.send(JSON.stringify({ type: 'stop' }))
  await once(owner, 'close')
  assert.equal((await fetch(endpoint, { headers })).status, 401)
  assert.equal((await once(await resume(secret), 'close'))[0], 4000)
})

test('detached writes are bounded and expire with the session', async (t) => {
  const { url, connect } = await start(t, { agentSessionMs: 500 })
  const browser = connect('agent', url)
  const { code, secret } = JSON.parse(await receive(browser))
  const endpoint = new URL('/mcp', url)
  const headers = { Authorization: 'Bearer ' + code }
  const client = new Client({ name: 'Phone', version: '1' })
  t.after(() => client.close())
  const review = receive(browser)
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }))
  await review
  browser.send(JSON.stringify({ type: 'approve' }))
  await receive(browser)
  browser.close()
  await once(browser, 'close')
  for (let i = 0; i < 8; i++) {
    const reply = await client.callTool({
      name: 'habit_create_goal',
      arguments: { key: String(i), title: 'Walk', repeat: 'daily' },
    })
    assert.deepEqual(reply.structuredContent, { queued: true, saved: false })
  }
  const busy = await client.callTool({ name: 'habit_due', arguments: {} })
  assert.deepEqual(busy.structuredContent, { error: 'browser_busy' })
  await new Promise((resolve) => setTimeout(resolve, 510))
  const expired = connect('agent/resume', url)
  await once(expired, 'open')
  expired.send(secret)
  assert.equal((await once(expired, 'close'))[0], 4000)
  assert.equal((await fetch(endpoint, { headers })).status, 401)
})

test('approved browser sessions expire and release pending calls', { timeout: 5000 }, async (t) => {
  const { url, connect } = await start(t, { agentSessionMs: 350 })
  const browser = connect('agent', url)
  const { code } = JSON.parse(await receive(browser))
  const endpoint = new URL('/mcp', url)
  const headers = { Authorization: 'Bearer ' + code }
  const client = new Client({ name: 'Test agent', version: '1' })
  t.after(() => client.close())
  const transport = new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } })
  const review = receive(browser)
  await client.connect(transport)
  assert.equal(JSON.parse(await review).type, 'review')
  browser.send(JSON.stringify({ type: 'approve' }))
  assert.equal(JSON.parse(await receive(browser)).type, 'connected')
  const closed = once(browser, 'close')
  const request = receive(browser)
  const pending = client.callTool({ name: 'habit_due', arguments: {} })
  assert.equal(JSON.parse(await request).name, 'habit_due')
  assert.deepEqual((await pending).structuredContent, { error: 'browser_disconnected' })
  await closed
  assert.equal(
    (
      await fetch(endpoint, {
        method: 'POST',
        headers: { ...headers, 'mcp-session-id': transport.sessionId! },
      })
    ).status,
    401,
  )
})

test('the agent guide advertises the public MCP endpoint without trusting forwarded headers', async (t) => {
  const { url } = await start(t)
  const guide = await fetch(url + '/llms.txt?ignored=1')
  const text = await guide.text()
  assert.ok(text.includes('MCP endpoint: ' + url + '/mcp'))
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
  assert.ok(proxy.body.includes('MCP endpoint: https://habit.example:8443/mcp'))
  assert.ok((await request(url, '[::1]:8787')).body.includes('http://[::1]:8787/mcp'))
  assert.equal((await request(url, 'bad@host.example')).status, 400)
  const pinned = await start(t, { origin: 'https://public.example:9443' })
  assert.ok((await request(pinned.url, 'internal.example')).body.includes('https://public.example:9443/mcp'))
})

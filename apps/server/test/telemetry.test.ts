import { startTelemetry } from '@habit/telemetry'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test, { type TestContext } from 'node:test'
import WebSocket from 'ws'
import { listen } from '../src/server.ts'

async function collector(t: TestContext) {
  const env = process.env
  process.env = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('OTEL_')))
  t.after(() => {
    process.env = env
  })
  assert.equal(await startTelemetry('habit-server'), undefined)
  const payloads = new Map<string, string>()
  const receiver = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    payloads.set(req.url!, body)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  t.after(() => {
    receiver.close()
  })
  const address = receiver.address()
  assert.ok(address && typeof address !== 'string')
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:' + address.port
  process.env.OTEL_SDK_DISABLED = 'true'
  assert.equal(await startTelemetry('habit-peer'), undefined)
  delete process.env.OTEL_SDK_DISABLED
  const telemetry = await startTelemetry('habit-server')
  assert.ok(telemetry)
  return { telemetry, payloads }
}

test('OTLP exports service load and failures without request or peer secrets', async (t) => {
  const { telemetry, payloads } = await collector(t)
  const server = await listen({ telemetry, roomTtlMs: 50, storageSocket: '/missing-habit-test/storage.sock' })
  try {
    const missing = await fetch(server.url + '/private-secret?key=query-secret', {
      headers: { authorization: 'Bearer header-secret' },
    })
    assert.equal(missing.status, 404)
    assert.equal((await fetch(server.url + '/api/storage/status')).status, 503)
    const ws = new WebSocket(server.url.replace('http:', 'ws:') + '/signal/secret-room-12345678')
    await once(ws, 'close')
  } finally {
    await server.close()
    await telemetry.shutdown()
  }
  const metrics = payloads.get('/v1/metrics')!
  const traces = payloads.get('/v1/traces')!
  for (const body of [metrics, traces]) {
    assert.ok(body)
    assert.match(body, /habit-server/)
    assert.doesNotMatch(body, /secret|missing-habit-test/)
    assert.match(body, /timeout/)
    assert.match(body, /503/)
  }
  assert.match(traces, /GET other/)
  assert.match(traces, /habit.signaling/)
  const instruments = JSON.parse(metrics).resourceMetrics[0].scopeMetrics[0].metrics
  const instrument = (name: string) => instruments.find((item: { name: string }) => item.name === name)
  for (const name of ['http.server.active_requests', 'habit.operation.active']) {
    for (const point of instrument(name).sum.dataPoints)
      assert.equal(Number(point.asDouble ?? point.asInt), 0)
  }
  for (const name of [
    'process.cpu.time',
    'process.memory.usage',
    'http.server.request.duration',
    'habit.signal.upgrades',
    'habit.operation.duration',
  ])
    assert.ok(instrument(name), name)
})

test('WebSocket metrics count UTF-8 payload bytes, rejected messages and successful sends by channel', async (t) => {
  const { telemetry, payloads } = await collector(t)
  const server = await listen({ telemetry })
  const base = server.url.replace('http:', 'ws:') + '/signal/'
  const offer = JSON.stringify({ type: 'offer', sdp: 'secret-🌱' })
  const invalid = 'secret-invalid'
  let greeting = ''
  try {
    const a = new WebSocket(base + 'secret-room-12345678')
    const b = new WebSocket(base + 'secret-room-12345678')
    await Promise.all([once(a, 'message'), once(b, 'message')])
    a.send(offer)
    assert.equal(String((await once(b, 'message'))[0]), offer)
    b.send(invalid)
    await Promise.all([once(a, 'close'), once(b, 'close')])

    const agent = new WebSocket(base + 'agent', { origin: server.url })
    greeting = String((await once(agent, 'message'))[0])
    agent.send(invalid)
    await once(agent, 'close')
  } finally {
    await server.close()
    await telemetry.shutdown()
  }

  const body = payloads.get('/v1/metrics')!
  assert.doesNotMatch(body, /secret/)
  const metrics = JSON.parse(body).resourceMetrics[0].scopeMetrics[0].metrics
  function point(name: string, channel: string, direction?: string) {
    const metric = metrics.find((m: { name: string }) => m.name === 'habit.websocket.' + name)
    const points = (metric.sum ?? metric.histogram).dataPoints
    const matching = points.filter((p: { attributes: { key: string; value: { stringValue: string } }[] }) => {
      const labels = Object.fromEntries(p.attributes.map((a) => [a.key, a.value.stringValue]))
      return labels.channel === channel && labels.direction === direction
    })
    assert.equal(matching.length, 1, name)
    return matching[0]
  }
  function value(p: { asInt?: string; asDouble?: number }) {
    return Number(p.asInt ?? p.asDouble)
  }
  function volume(channel: string, direction: string, ...messages: string[]) {
    const total = messages.reduce((n, m) => n + Buffer.byteLength(m), 0)
    assert.equal(value(point('messages', channel, direction)), messages.length)
    assert.equal(value(point('bytes', channel, direction)), total)
    const size = point('message.size', channel, direction)
    assert.equal(Number(size.count), messages.length)
    assert.equal(size.sum, total)
  }
  volume('signaling', 'inbound', offer, invalid)
  volume('signaling', 'outbound', 'ready', 'ready', offer)
  volume('agent', 'inbound', invalid)
  volume('agent', 'outbound', greeting)
  for (const channel of ['agent', 'signaling']) {
    assert.equal(value(point('connections', channel)), 0)
    assert.equal(value(point('errors', channel, 'inbound')), 1)
  }
})

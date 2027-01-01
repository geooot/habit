import { captureExports } from './otlp.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import WebSocket from 'ws'
import { listen } from '../src/server.ts'

test('OTLP exports service load and failures without request or peer secrets', async (t) => {
  const { telemetry, payloads } = await captureExports(t)
  const server = await listen({ telemetry, roomTtlMs: 50 })
  try {
    const missing = await fetch(server.url + '/private-secret?key=query-secret', {
      headers: { authorization: 'Bearer header-secret' },
    })
    assert.equal(missing.status, 404)
    assert.equal((await fetch(server.url + '/api/storage/status')).status, 404)
    const ws = new WebSocket(
      server.url.replace('http:', 'ws:') + '/signal/habit-pair-v2-secret-' + 'a'.repeat(36),
    )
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
    assert.match(body, /404/)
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
  const { telemetry, payloads } = await captureExports(t)
  const server = await listen({ telemetry })
  const base = server.url.replace('http:', 'ws:') + '/signal/'
  const hello = 'secret-' + 'b'.repeat(80)
  const invalid = 'secret-invalid-🌱'
  try {
    const a = new WebSocket(base + 'habit-pair-v2-secret-' + 'a'.repeat(36))
    const b = new WebSocket(base + 'habit-pair-v2-secret-' + 'a'.repeat(36))
    await Promise.all([once(a, 'message'), once(b, 'message')])
    a.send(hello)
    assert.equal(String((await once(b, 'message'))[0]), hello)
    b.send(invalid)
    await Promise.all([once(a, 'close'), once(b, 'close')])
    const recovery = new WebSocket(base + 'habit-recovery-v1-' + crypto.randomUUID())
    await once(recovery, 'open')
    recovery.close()
    await once(recovery, 'close')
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
  const rooms = metrics.find((m: { name: string }) => m.name === 'habit.pairing.rooms')
  assert.deepEqual(rooms.sum.dataPoints.map(value), [1, 1])
  const wait = metrics.find((m: { name: string }) => m.name === 'habit.pairing.wait')
  assert.equal(Number(wait.histogram.dataPoints[0].count), 1)
  assert.equal(value(point('connections', 'recovery')), 0)
  volume('pairing', 'inbound', hello, invalid)
  volume('pairing', 'outbound', 'ready', 'ready', hello)
  assert.equal(value(point('connections', 'pairing')), 0)
  assert.equal(value(point('errors', 'pairing', 'inbound')), 1)
})

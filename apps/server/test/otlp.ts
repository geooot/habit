import { startTelemetry } from '@habit/telemetry'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import type { TestContext } from 'node:test'

export async function captureExports(t: TestContext) {
  const env = process.env
  process.env = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('OTEL_')))
  t.after(() => {
    process.env = env
  })
  assert.equal(await startTelemetry('habit-server'), undefined)
  const payloads = new Map<string, string>()
  const receiver = Fastify()
  receiver.post('/v1/:signal', (request) => {
    payloads.set(request.url, JSON.stringify(request.body))
    return {}
  })
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = await receiver.listen({ host: '127.0.0.1', port: 0 })
  t.after(() => receiver.close())
  process.env.OTEL_SDK_DISABLED = 'true'
  assert.equal(await startTelemetry('habit-peer'), undefined)
  delete process.env.OTEL_SDK_DISABLED
  const telemetry = await startTelemetry('habit-server')
  assert.ok(telemetry)
  return { telemetry, payloads }
}

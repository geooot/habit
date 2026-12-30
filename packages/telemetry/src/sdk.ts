import type { IncomingMessage, ServerResponse } from 'node:http'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import {
  defaultTextMapGetter,
  defaultTextMapSetter,
  ROOT_CONTEXT,
  trace,
  SpanKind,
  SpanStatusCode,
} from '@opentelemetry/api'
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'

const seconds = {
  unit: 's',
  advice: {
    explicitBucketBoundaries: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 60, 120],
  },
}

// Only export known routes. Paths, headers, errors and peer data may contain secrets.
const routes = new Set([
  '/mcp',
  '/llms.txt',
  '/api/storage/status',
  '/api/storage/pairings',
  '/api/storage/pairings/current',
])

export function createTelemetry(service: string, metrics: boolean, traces: boolean) {
  const propagator = new W3CTraceContextPropagator()
  const resource = resourceFromAttributes({ 'service.name': service })
  const interval = Number(process.env.OTEL_METRIC_EXPORT_INTERVAL ?? 30000)
  const reader = metrics
    ? new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter(),
        exportIntervalMillis: Number.isSafeInteger(interval) && interval > 0 ? interval : 30000,
      })
    : undefined
  const processor = traces ? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }) : undefined
  const meters = new MeterProvider({ resource, readers: reader ? [reader] : [] })
  const spans = new TracerProvider({ resource, spanProcessors: processor ? [processor] : [] })
  const meter = meters.getMeter('habit')
  const tracer = traces ? spans.getTracer('habit') : undefined
  const delay = monitorEventLoopDelay()
  if (metrics) delay.enable()
  meter.createObservableGauge('nodejs.eventloop.delay.p99', { unit: 's' }).addCallback((obs) => {
    if (delay.count) obs.observe(delay.percentile(99) / 1e9)
    delay.reset()
  })
  meter
    .createObservableGauge('process.memory.usage', { unit: 'By' })
    .addCallback((obs) => obs.observe(process.memoryUsage.rss()))
  meter.createObservableCounter('process.cpu.time', { unit: 's' }).addCallback((obs) => {
    const { user, system } = process.cpuUsage()
    obs.observe((user + system) / 1e6)
  })
  const active = meter.createUpDownCounter('http.server.active_requests')
  const duration = meter.createHistogram('http.server.request.duration', seconds)
  const work = meter.createHistogram('habit.operation.duration', seconds)
  const running = meter.createUpDownCounter('habit.operation.active')
  const upgrades = meter.createCounter('habit.signal.upgrades')
  const connections = meter.createUpDownCounter('habit.websocket.connections')
  const messages = meter.createCounter('habit.websocket.messages')
  const bytes = meter.createCounter('habit.websocket.bytes', { unit: 'By' })
  const size = meter.createHistogram('habit.websocket.message.size', {
    unit: 'By',
    advice: {
      explicitBucketBoundaries: [16, 64, 256, 1024, 4096, 16384, 32768, 65536, 131072, 262144, 1048576],
    },
  })
  const errors = meter.createCounter('habit.websocket.errors')
  const sessions = meter.createUpDownCounter('habit.agent.sessions')
  const retries = meter.createCounter('habit.peer.connect.retries')
  return {
    sessions,
    retries,
    websocket(channel: 'signaling' | 'agent') {
      if (!metrics) return
      return {
        connections(delta: 1 | -1) {
          connections.add(delta, { channel })
        },
        message(direction: 'inbound' | 'outbound', length: number) {
          const attributes = { channel, direction }
          messages.add(1, attributes)
          bytes.add(length, attributes)
          size.record(length, attributes)
        },
        error(type: 'protocol' | 'delivery' | 'socket') {
          errors.add(1, {
            channel,
            'error.type': type,
            direction: type === 'protocol' ? 'inbound' : type === 'delivery' ? 'outbound' : 'unknown',
          })
        },
      }
    },
    upgrade(status: number) {
      upgrades.add(1, { 'http.response.status_code': status })
    },
    request(req: IncomingMessage, res: ServerResponse, source: 'public' | 'socket') {
      const route = req.url && routes.has(req.url) ? req.url : 'other'
      const method =
        req.method && ['GET', 'HEAD', 'POST', 'DELETE'].includes(req.method) ? req.method : '_OTHER'
      const attributes = { 'http.request.method': method, 'http.route': route }
      const start = performance.now()
      // Only trust context supplied by the server over the private storage socket.
      const parent =
        source === 'socket'
          ? propagator.extract(ROOT_CONTEXT, req.headers, defaultTextMapGetter)
          : ROOT_CONTEXT
      const span = tracer?.startSpan(method + ' ' + route, { kind: SpanKind.SERVER, attributes }, parent)
      active.add(1, attributes)
      res.once('close', () => {
        const outcome = res.writableFinished
          ? { 'http.response.status_code': res.statusCode }
          : { 'error.type': 'aborted' }
        active.add(-1, attributes)
        duration.record((performance.now() - start) / 1000, { ...attributes, ...outcome })
        span?.setAttributes(outcome)
        if (!res.writableFinished || res.statusCode >= 500) span?.setStatus({ code: SpanStatusCode.ERROR })
        span?.end()
      })
      if (span && source === 'public' && route.startsWith('/api/storage/')) {
        const headers: Record<string, string> = {}
        propagator.inject(trace.setSpan(ROOT_CONTEXT, span), headers, defaultTextMapSetter)
        return headers.traceparent
      }
    },
    operation(operation: 'sync' | 'recovery' | 'pairing' | 'signaling' | 'agent') {
      const start = performance.now()
      const span = tracer?.startSpan('habit.' + operation)
      running.add(1, { operation })
      let finished = false
      return (outcome: 'success' | 'error' | 'timeout' | 'cancelled' | 'disconnected') => {
        if (finished) return
        finished = true
        running.add(-1, { operation })
        work.record((performance.now() - start) / 1000, { operation, outcome })
        span?.setAttribute('outcome', outcome)
        if (outcome === 'error' || outcome === 'timeout') span?.setStatus({ code: SpanStatusCode.ERROR })
        span?.end()
      }
    },
    async shutdown() {
      delay.disable()
      await Promise.allSettled([meters.shutdown(), spans.shutdown()])
    },
  }
}

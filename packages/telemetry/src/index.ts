import type { createTelemetry } from './sdk.ts'

export type { MailboxChanges } from './mailbox.ts'
export type RelayChannel = 'pairing' | 'recovery'
export type Telemetry = ReturnType<typeof createTelemetry>

export async function startTelemetry(service: 'habit-server' | 'habit-peer') {
  const env = process.env
  if (env.OTEL_SDK_DISABLED?.toLowerCase() === 'true') return
  const metrics =
    !!(env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT) &&
    env.OTEL_METRICS_EXPORTER !== 'none'
  const traces =
    !!(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT) &&
    env.OTEL_TRACES_EXPORTER !== 'none'
  if (!metrics && !traces) return
  try {
    const { createTelemetry } = await import('./sdk.ts')
    return createTelemetry(env.OTEL_SERVICE_NAME || service, metrics, traces)
  } catch {
    console.error('OpenTelemetry initialization failed. Check OTLP configuration.')
  }
}

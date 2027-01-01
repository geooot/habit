import type { BatchObservableResult, Meter } from '@opentelemetry/api'

export type MailboxChanges = {
  queued?: number
  acknowledgedAfterMs?: number
  expired?: number
  removed?: number
  reset?: number
}

export function observeMailbox(
  meter: Meter,
  read: () => { packets: number; bytes: number; oldest: number | null },
) {
  const packets = meter.createObservableGauge('habit.mailbox.queued')
  const bytes = meter.createObservableGauge('habit.mailbox.queued.size', { unit: 'By' })
  const age = meter.createObservableGauge('habit.mailbox.oldest.age', { unit: 's' })
  const instruments = [packets, bytes, age]
  // One consistent snapshot per export, including messages from before restart.
  function observe(result: BatchObservableResult) {
    const snapshot = read()
    result.observe(packets, snapshot.packets)
    result.observe(bytes, snapshot.bytes)
    result.observe(age, snapshot.oldest === null ? 0 : Math.max(0, Date.now() - snapshot.oldest) / 1000)
  }
  meter.addBatchObservableCallback(observe, instruments)

  const events = meter.createCounter('habit.mailbox.packets')
  for (const event of ['queued', 'acknowledged', 'expired', 'removed', 'reset']) events.add(0, { event })
  const latency = meter.createHistogram('habit.mailbox.delivery.duration', {
    unit: 's',
    advice: {
      explicitBucketBoundaries: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 300, 900, 3600, 21600, 86400, 259200, 604800],
    },
  })
  return {
    committed({ queued, acknowledgedAfterMs, expired, removed, reset }: MailboxChanges) {
      if (queued) events.add(queued, { event: 'queued' })
      if (expired) events.add(expired, { event: 'expired' })
      if (removed) events.add(removed, { event: 'removed' })
      if (reset) events.add(reset, { event: 'reset' })
      if (acknowledgedAfterMs !== undefined) {
        events.add(1, { event: 'acknowledged' })
        latency.record(Math.max(0, acknowledgedAfterMs) / 1000)
      }
    },
    close() {
      meter.removeBatchObservableCallback(observe, instruments)
    },
  }
}

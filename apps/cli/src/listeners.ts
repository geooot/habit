import type { Telemetry } from '@habit/telemetry'
import { setTimeout as delay } from 'node:timers/promises'
import {
  recoveryChannel,
  member,
  serveBackup,
  syncMailbox,
  syncFailure,
  deliveryStatus,
  requireCapability,
  type Persist,
  type Installation,
} from '@habit/client'

export function checkStorage(state: Installation) {
  const { profile } = state
  const device = member(profile).device
  requireCapability(device, profile.accountId, 'sync')
  if (
    device.capabilities.length !== 1 ||
    profile.secret ||
    profile.receiving ||
    profile.history?.length ||
    profile.recoveryKey
  )
    throw new Error('Use a separate sync-only profile for storage.')
}

export async function listenForPeers(
  server: string,
  current: () => Installation,
  persist: (next: Installation) => Promise<void>,
  signal: AbortSignal,
  telemetry?: Telemetry,
) {
  // Keep recovery separate from replication. An interrupted download can
  // neither write a replica nor block a normal sync connection.
  async function recoveryListener(origin: string, id: string) {
    while (!signal.aborted) {
      let end: ReturnType<Telemetry['operation']> | undefined
      try {
        const link = await recoveryChannel(origin, id, false, signal)
        try {
          end = telemetry?.operation('recovery')
          await serveBackup(current(), link)
          end?.('success')
        } finally {
          link.close()
        }
      } catch {
        if (end) end(signal.aborted ? 'cancelled' : 'error')
        else if (!signal.aborted) telemetry?.retries.add(1, { operation: 'recovery' })
        if (!signal.aborted) await delay(500)
      }
    }
  }
  if (!member(current().profile).device.capabilities.includes('decrypt'))
    void recoveryListener(server, current().profile.deviceId)
  console.error('Listening as ' + current().profile.deviceId)
  let failure: string | undefined
  let retry = 1000
  while (!signal.aborted) {
    const end = telemetry?.operation('sync')
    try {
      const before = current()
      const next = await syncMailbox(
        server,
        before,
        persist,
        AbortSignal.any([signal, AbortSignal.timeout(25000)]),
      )
      if (failure) console.error('Mailbox sync resumed.')
      failure = undefined
      if (next !== before) console.log('Synchronized')
      end?.('success')
      retry = 1500
    } catch (error) {
      const reason = syncFailure(error)
      if (!signal.aborted && failure !== reason) console.error('Mailbox sync failed.', reason)
      failure = reason
      end?.(signal.aborted ? 'cancelled' : 'error')
      if (!signal.aborted) telemetry?.retries.add(1, { operation: 'sync' })
      retry = Math.min(15000, retry * 2)
    }
    await delay(retry, undefined, { signal }).catch(() => {})
  }
}

export async function syncOwner(server: string, state: Installation, persist: Persist, signal: AbortSignal) {
  const { ownerId, deviceId } = state.profile
  if (!ownerId || ownerId === deviceId) throw new Error('Expected a paired device.')
  return deliveryStatus(await syncMailbox(server, state, persist, signal))
}

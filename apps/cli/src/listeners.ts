import type { Telemetry } from '@habit/telemetry'
import { setTimeout as delay } from 'node:timers/promises'
import {
  connect,
  member,
  recoveryRoom,
  serveBackup,
  synchronize,
  requireCapability,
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
  target?: string,
  telemetry?: Telemetry,
) {
  // Keep recovery separate from replication. An interrupted download can
  // neither write a replica nor block a normal sync connection.
  async function recoveryListener(origin: string, room: string) {
    while (!signal.aborted) {
      let end: ReturnType<Telemetry['operation']> | undefined
      try {
        const link = await connect(origin, room, false, signal, 60000)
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
  if (!target) {
    if (!member(current().profile).device.capabilities.includes('decrypt'))
      void recoveryListener(server, recoveryRoom(current().profile.deviceId))
    console.error('Listening as ' + current().profile.deviceId)
  }
  do {
    let end: ReturnType<Telemetry['operation']> | undefined
    try {
      const link = await connect(
        server,
        target ?? current().profile.deviceId,
        !!target,
        signal,
        target ? 15000 : 60000,
      )
      try {
        end = telemetry?.operation('sync')
        await synchronize(current(), link, persist, target)
        end?.('success')
        console.log('Synchronized')
      } finally {
        link.close()
      }
    } catch (error) {
      if (end) end(signal.aborted ? 'cancelled' : 'error')
      else if (!signal.aborted) telemetry?.retries.add(1, { operation: 'sync' })
      if (signal.aborted) break
      if (target) throw error
      console.error('Waiting for a peer. Retrying.')
      await delay(1000)
    }
  } while (!target && !signal.aborted)
}

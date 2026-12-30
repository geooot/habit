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
) {
  // Keep recovery separate from replication. An interrupted download can
  // neither write a replica nor block a normal sync connection.
  async function recoveryListener(origin: string, room: string) {
    while (!signal.aborted) {
      try {
        const link = await connect(origin, room, false, signal, 60000)
        try {
          await serveBackup(current(), link)
        } finally {
          link.close()
        }
      } catch {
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
    try {
      const link = await connect(
        server,
        target ?? current().profile.deviceId,
        !!target,
        signal,
        target ? 15000 : 60000,
      )
      try {
        await synchronize(current(), link, persist, target)
        console.log('Synchronized')
      } finally {
        link.close()
      }
    } catch (error) {
      if (signal.aborted) break
      if (target) throw error
      console.error('Waiting for a peer. Retrying.')
      await delay(1000)
    }
  } while (!target && !signal.aborted)
}

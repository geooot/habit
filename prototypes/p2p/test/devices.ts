import type { Device } from '@habit/client'

// Pre-approved by the harness, never taken from signaling or remote messages.
export const ownerDevice: Device = {
  accountId: 'home',
  deviceId: 'a',
  capabilities: ['sync', 'decrypt', 'entries', 'goals', 'manage'],
}
export const guestDevice: Device = {
  accountId: 'home',
  deviceId: 'b',
  capabilities: ['sync', 'decrypt', 'entries'],
}
export const syncDevice: Device = { accountId: 'home', deviceId: 'c', capabilities: ['sync'] }

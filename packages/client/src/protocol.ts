import type { Device } from '@habit/domain'
import type { JWK } from 'jose'
export type Member = { device: Device; signing: JWK; receiving?: JWK; label: string; sourceId?: string }
export type Profile = {
  accountId: string
  deviceId: string
  signing: JWK
  receiving?: JWK
  timeZone?: string
  recoveryKey?: string
  secret?: string
  epoch: number
  history?: { epoch: number; secret: string; accepted: string[] }[]
  members: Member[]
  directory?: string
  revision?: number
  ownerId?: string
}
export interface Link {
  send: (data: string) => void | Promise<void>
  receive: () => Promise<string>
}

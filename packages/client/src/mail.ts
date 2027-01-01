import { base64url, calculateJwkThumbprint, decodeJwt, type JWK } from 'jose'
import { z } from 'zod'
import { requireCapability, validateDevice } from '@habit/domain'
import { maxMembers, verify, type Directory } from './pairing.ts'

export { maxDirectory, maxPairFrames } from './pairing.ts'
export const mailType = 'habit-mail-v1'
export const retention = 7 * 86400000
export const maxVector = 512 * 1024
export const maxUpdate = 24 * 1024 * 1024
const id = z.string().regex(/^[-0-9a-f]{36}$/)
const hash = z.string().regex(/^[\w-]{43}$/)
const position = z.strictObject({ sender: id, nonce: z.uuid() })
const request = z.strictObject({
  box: hash,
  device: id,
  revision: z.number().int().positive(),
  at: z.number().int(),
  nonce: z.uuid(),
  protocol: z.literal(2).optional(),
  prepare: z.boolean().optional(),
  vector: hash.optional(),
  post: z.strictObject({ hash, recipient: id.optional(), previous: z.uuid().optional() }).optional(),
  ack: position.optional(),
  reset: position.optional(),
})
export type Mail = z.infer<typeof request>
export type Packet = { sender: string; proof: string; update: string }
export type Inbox = {
  directory?: string
  tails: Record<string, string>
  vectors?: { device: string; proof: string; vector: string }[]
  packet?: Packet
  receipts: { device: string; proof: string }[]
}

export function mailboxId(key: JWK) {
  return calculateJwkThumbprint(key)
}
export async function digest(update: string) {
  return base64url.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(update))),
  )
}

// The owner key names the mailbox. A different owner cannot replace its
// directory by claiming the same account or device ID.
export async function readDirectory(box: string, signed: string) {
  const data = decodeJwt(signed) as unknown as Directory
  if (!Array.isArray(data.members) || data.members.length > maxMembers) throw new Error('Invalid directory')
  const owner = data.members.find((m) => m.device.deviceId === data.ownerId)
  if (!owner || (await mailboxId(owner.signing)) !== box) throw new Error('Wrong mailbox')
  const directory = await verify<Directory>(owner.signing, 'habit-directory-v1', signed)
  requireCapability(owner.device, directory.accountId, 'manage')
  if (!Number.isSafeInteger(directory.revision) || directory.revision < 1) throw new Error('Invalid revision')
  for (const m of directory.members) {
    validateDevice(m.device)
    id.parse(m.device.deviceId)
    if (m.device.accountId !== directory.accountId || m.signing.d || m.receiving?.d || m.label)
      throw new Error('Invalid public membership')
  }
  return directory
}

export async function readMail(key: JWK, box: string, device: string, proof: string) {
  const mail = request.parse(await verify<Mail>(key, mailType, proof))
  if (mail.box !== box || mail.device !== device) throw new Error('Wrong mailbox or device')
  return mail
}

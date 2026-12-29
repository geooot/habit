import {
  applyOperation,
  createSnapshot,
  requireCapability,
  type Device,
  type Operation,
  type Snapshot,
} from '@habit/client'
import {
  base64url,
  calculateJwkThumbprint,
  compactDecrypt,
  CompactEncrypt,
  CompactSign,
  compactVerify,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
} from 'jose'
import * as Y from 'yjs'

// The storage peer only sees this append-only collection of opaque messages.
// Yjs supplies state vectors and deltas. Its insertion order never decides credit.
export function messages(doc: Y.Doc) {
  return doc.getArray<string>('messages')
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
type ContentIdentity = Awaited<ReturnType<typeof contentIdentity>>
export type Contact = { device: Device; signing: JWK; receiving: JWK }
export async function contentIdentity(device: Device) {
  // Only installations allowed to decrypt need application key pairs.
  // Sync connections use the same independently pinned device membership.
  requireCapability(device, device.accountId, 'decrypt')
  const signing = await generateKeyPair('ES256')
  const receiving = await generateKeyPair('ECDH-ES')
  const contact: Contact = {
    device,
    signing: await exportJWK(signing.publicKey),
    receiving: await exportJWK(receiving.publicKey),
  }
  return { signing: signing.privateKey, receiving: receiving.privateKey, contact }
}

type Group = { accountId: string; timeZone: string; key: Uint8Array }
export function createGroup(accountId: string, timeZone: string): Group {
  return { accountId, timeZone, key: crypto.getRandomValues(new Uint8Array(32)) }
}

async function sign(device: ContentIdentity, body: unknown, type: string) {
  return new CompactSign(encoder.encode(JSON.stringify(body)))
    .setProtectedHeader({
      alg: 'ES256',
      typ: type,
      kid: await calculateJwkThumbprint(device.contact.signing),
    })
    .sign(device.signing)
}

// The fixture pins both contacts independently before rendezvous. Never trust
// a key announced by signaling. This spike models one admission and one epoch.
export async function invite(owner: ContentIdentity, recipient: Contact, group: Group) {
  requireCapability(owner.contact.device, group.accountId, 'manage')
  requireCapability(recipient.device, group.accountId, 'decrypt')
  const signed = await sign(
    owner,
    {
      ...group,
      deviceId: recipient.device.deviceId,
      capabilities: [...recipient.device.capabilities].sort(),
      key: base64url.encode(group.key),
      recipient: await calculateJwkThumbprint(recipient.receiving),
      signer: await calculateJwkThumbprint(recipient.signing),
    },
    'habit-invite',
  )
  return new CompactEncrypt(encoder.encode(signed))
    .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(await importJWK(recipient.receiving, 'ECDH-ES'))
}

export async function accept(device: ContentIdentity, owner: Contact, invitation: string): Promise<Group> {
  const local = device.contact.device
  requireCapability(local, local.accountId, 'decrypt')
  requireCapability(owner.device, local.accountId, 'manage')
  const { plaintext } = await compactDecrypt(invitation, device.receiving, {
    keyManagementAlgorithms: ['ECDH-ES'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  const { payload, protectedHeader } = await compactVerify(
    plaintext,
    await importJWK(owner.signing, 'ES256'),
    { algorithms: ['ES256'] },
  )
  const body = JSON.parse(decoder.decode(payload))
  if (
    protectedHeader.typ !== 'habit-invite' ||
    body.accountId !== local.accountId ||
    body.deviceId !== local.deviceId ||
    JSON.stringify(body.capabilities) !== JSON.stringify([...local.capabilities].sort()) ||
    body.recipient !== (await calculateJwkThumbprint(device.contact.receiving)) ||
    body.signer !== (await calculateJwkThumbprint(device.contact.signing))
  )
    throw new Error('Wrong recipient')
  return { accountId: body.accountId, timeZone: body.timeZone, key: base64url.decode(body.key) }
}

type Event = { operation: Operation; clock: number; accountId: string }
function authorizeChange(device: Device, accountId: string, operation: Operation) {
  const kind = operation.change.kind
  requireCapability(device, accountId, kind === 'revision' || kind === 'metric' ? 'goals' : 'entries')
}

export async function append(
  doc: Y.Doc,
  group: Group,
  device: ContentIdentity,
  operation: Operation,
  clock: number,
) {
  authorizeChange(device.contact.device, group.accountId, operation)
  const body: Event = { operation, clock, accountId: group.accountId }
  const signed = await sign(device, body, 'habit-change')
  const envelope = await new CompactEncrypt(encoder.encode(signed))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .encrypt(group.key)
  messages(doc).push([envelope])
}

type Author = { device: Device; key: CryptoKey }
async function read(envelope: string, group: Group, contacts: Map<string, Author>) {
  const { plaintext } = await compactDecrypt(envelope, group.key, {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  const { payload, protectedHeader } = await compactVerify(
    plaintext,
    (header) => {
      const signer = header.kid && contacts.get(header.kid)
      if (!signer) throw new Error('Unapproved author')
      return signer.key
    },
    { algorithms: ['ES256'] },
  )
  const event: Event = JSON.parse(decoder.decode(payload))
  if (
    protectedHeader.typ !== 'habit-change' ||
    event.accountId !== group.accountId ||
    !Number.isSafeInteger(event.clock) ||
    event.clock < 1 ||
    typeof event.operation?.id !== 'string' ||
    !event.operation.id
  )
    throw new Error('Invalid event')
  authorizeChange(contacts.get(protectedHeader.kid!)!.device, group.accountId, event.operation)
  return event
}

export async function project(doc: Y.Doc, group: Group, viewer: Device, members: Contact[]) {
  requireCapability(viewer, group.accountId, 'decrypt')
  const contacts = new Map<string, Author>()
  for (const member of members) {
    const key = await importJWK(member.signing, 'ES256')
    if (key instanceof Uint8Array) throw new Error('Public key required')
    contacts.set(await calculateJwkThumbprint(member.signing), { device: member.device, key })
  }
  const events = new Map<string, Event>()
  const conflicts = new Set<string>()
  let unreadable = 0
  for (const envelope of messages(doc).toArray()) {
    try {
      const event = await read(envelope, group, contacts)
      const id = event.operation.id
      const existing = events.get(id)
      if (existing && JSON.stringify(event) !== JSON.stringify(existing)) conflicts.add(id)
      events.set(id, event)
    } catch {
      unreadable++
    }
  }
  // Rebuild from the union on every merge. A peer may learn of an earlier
  // concurrent edit after crediting its own optimistic edit.
  const ordered = [...events.values()]
    .filter((e) => !conflicts.has(e.operation.id))
    .sort((a, b) => a.clock - b.clock || (a.operation.id < b.operation.id ? -1 : 1))
  let snapshot: Snapshot = createSnapshot(group.accountId, group.timeZone)
  let clock = 0
  for (const { operation, clock: counter } of ordered) {
    try {
      snapshot = applyOperation(snapshot, operation)
      clock = Math.max(clock, counter)
    } catch {
      conflicts.add(operation.id)
    }
  }
  return { snapshot, clock, unreadable, review: [...conflicts].sort() }
}

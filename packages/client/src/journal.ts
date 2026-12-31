import {
  base64url,
  compactDecrypt,
  CompactEncrypt,
  CompactSign,
  compactVerify,
  decodeProtectedHeader,
  importJWK,
} from 'jose'
import { requireCapability, type Device } from '@habit/domain'
import type { Operation } from './index.ts'
import type { Member, Profile } from './protocol.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export type Resolution = { id: string; version: string; action: 'keep' | 'retry' }
export type Proposal = {
  operation: Operation
  // Unix milliseconds at local save. Legacy journals lacked an edit time.
  editedAt?: number
  resolution?: Resolution
  parents: string[]
  // The last accepted operation touching each affected record, in batch order.
  before: (string | null)[]
}
export type Authored = Proposal & { author: string }

export function member(profile: Profile, id: string) {
  const contact = profile.members.find((m) => m.device.deviceId === id)
  if (!contact) throw new Error('Unknown member')
  return contact
}

export function content(profile: Profile) {
  const local = member(profile, profile.deviceId)
  requireCapability(local.device, profile.accountId, 'decrypt')
  if (!profile.secret || !profile.timeZone || base64url.decode(profile.secret).length !== 32)
    throw new Error('Missing content key or calendar')
  return { local, secret: profile.secret, timeZone: profile.timeZone }
}

export function changes({ change }: Operation) {
  return change.kind === 'batch' ? change.changes : [change]
}

export function authorize(author: Member, account: string, operation: Operation) {
  const batch = changes(operation)
  if (
    typeof operation.id !== 'string' ||
    !operation.id.trim() ||
    !Array.isArray(batch) ||
    batch.length < 1 ||
    batch.length > 100
  )
    throw new Error('Invalid operation')
  for (const change of batch) {
    if (change.kind === 'appearance' || change.kind === 'cancel') {
      requireCapability(author.device, account, 'goals')
      if (!change.goalId) throw new Error('Missing goal identity')
      continue
    }
    if (change.kind === 'revision' || change.kind === 'edit' || change.kind === 'metric') {
      requireCapability(author.device, account, 'goals')
      if (change.kind === 'metric' ? !change.metric?.metricId : !change.revision?.goalId)
        throw new Error('Missing goal or metric identity')
      continue
    }
    if (change.kind !== 'correct' && change.kind !== 'log' && change.kind !== 'retract')
      throw new Error('Unknown change')
    const entry = change.kind === 'retract' ? change.previous : change.entry
    if (
      !entry?.entryId ||
      entry.accountId !== account ||
      (change.kind === 'correct' && change.previous?.accountId !== account)
    )
      throw new Error('Unknown entry or wrong account')
    if (author.device.capabilities.includes('import')) {
      requireCapability(author.device, account, 'import')
      if (
        !author.sourceId ||
        (change.kind !== 'log' && change.kind !== 'correct') ||
        change.entry.confirmed ||
        change.entry.origin?.sourceId !== author.sourceId
      )
        throw new Error('Invalid source or import operation')
    } else {
      requireCapability(author.device, account, 'entries')
    }
  }
}

export async function writer(profile: Profile) {
  const { local, secret } = content(profile)
  if (!profile.signing.d || profile.signing.x !== local.signing.x || profile.signing.y !== local.signing.y)
    throw new Error('Wrong signing identity')
  const signing = await importJWK(profile.signing, 'ES256')
  const key = base64url.decode(secret)
  return async (proposal: Proposal) => {
    authorize(local, profile.accountId, proposal.operation)
    const body = { ...proposal, accountId: profile.accountId, epoch: profile.epoch }
    const signed = await new CompactSign(encoder.encode(JSON.stringify(body)))
      .setProtectedHeader({ alg: 'ES256', typ: 'habit-operation', kid: profile.deviceId })
      .sign(signing)
    return new CompactEncrypt(encoder.encode(signed))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'habit-journal', kid: String(profile.epoch) })
      .encrypt(key)
  }
}

async function fingerprint(envelope: string) {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(envelope))))
}

export async function readJournal(envelopes: string[], profile: Profile, upgrade = false) {
  const { secret } = content(profile)
  const keys = new Map(profile.members.map((m) => [m.device.deviceId, m]))
  const publicKeys = new Map<string, Awaited<ReturnType<typeof importJWK>>>()
  const history = new Map(
    profile.history?.map((h) => [
      h.epoch,
      {
        key: base64url.decode(h.secret),
        accepted: new Set(h.accepted),
      },
    ]),
  )
  const current = base64url.decode(secret)
  const verified: Authored[] = []
  const byEnvelope = new Map<string, Authored>()
  const outstanding: Authored[] = []
  const excluded = new Map<string, string[]>()
  const accepted: string[] = []
  let unreadable = 0
  for (const envelope of new Set(envelopes)) {
    try {
      const epoch = Number(decodeProtectedHeader(envelope).kid)
      const old = epoch < profile.epoch ? history.get(epoch) : undefined
      if (epoch !== profile.epoch && !old) throw new Error('Unknown key epoch')
      const hash = await fingerprint(envelope)
      // An old key alone cannot authorize any more edits. Only the exact
      // ciphertext approved at rotation may use a former member's grants.
      const stale = old && !old.accepted.has(hash)
      if (stale && !upgrade) continue
      const { plaintext } = await compactDecrypt(envelope, old?.key ?? current, {
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM'],
      })
      const author = decodeProtectedHeader(decoder.decode(plaintext)).kid
      const contact = author && keys.get(author)
      if (!author || !contact || contact.signing.d) throw new Error('Unknown signing key')
      if (stale && author !== profile.deviceId && !contact.device.revokedAt) continue
      let key = publicKeys.get(author)
      if (!key) {
        key = await importJWK(contact.signing, 'ES256')
        publicKeys.set(author, key)
      }
      const { payload, protectedHeader } = await compactVerify(plaintext, key, { algorithms: ['ES256'] })
      const event = JSON.parse(decoder.decode(payload))
      if (
        protectedHeader.typ !== 'habit-operation' ||
        event.accountId !== profile.accountId ||
        event.epoch !== epoch ||
        (event.editedAt !== undefined && (!Number.isSafeInteger(event.editedAt) || event.editedAt < 0)) ||
        !Array.isArray(event.parents) ||
        !event.parents.every((p: unknown) => typeof p === 'string') ||
        !Array.isArray(event.before) ||
        !event.before.every((p: unknown) => p === null || typeof p === 'string')
      )
        throw new Error('Invalid operation envelope')
      const { operation, parents, before, resolution, editedAt } = event
      if (
        resolution !== undefined &&
        (typeof resolution?.id !== 'string' ||
          typeof resolution.version !== 'string' ||
          (resolution.action !== 'keep' && resolution.action !== 'retry'))
      )
        throw new Error('Invalid review decision')
      if (stale && contact.device.revokedAt) {
        // This old operation can never apply. Only retain its signed incoming
        // edges, so a survivor can order its own edit after earlier history.
        excluded.set(operation.id, parents)
        continue
      }
      // Expiry blocks new exchanges, not replay of previously received edits.
      // Rotation pins the exact ciphertext cutoff just like manual revocation.
      const device: Device = {
        ...contact.device,
        expiresAt: undefined,
        kind: undefined,
        revokedAt: old && !stale ? undefined : contact.device.revokedAt,
      }
      authorize({ ...contact, device }, profile.accountId, operation)
      const proposal = { operation, author, parents, before, resolution, editedAt }
      if (stale) outstanding.push(proposal)
      else {
        verified.push(proposal)
        byEnvelope.set(envelope, proposal)
        if (!old) accepted.push(hash)
      }
    } catch {
      // Quarantine a bad ciphertext without blocking independent, valid edits.
      unreadable++
    }
  }
  for (const event of verified) excluded.delete(event.operation.id)
  return { verified, byEnvelope, outstanding, excluded, accepted: accepted.sort(), unreadable }
}

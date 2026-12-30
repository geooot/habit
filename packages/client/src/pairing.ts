import {
  base64url,
  CompactEncrypt,
  compactDecrypt,
  CompactSign,
  compactVerify,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
} from 'jose'
import { requireCapability, validateDevice, type Capability, type Device } from '@habit/domain'
import { protect } from './sealed.ts'
import type { Member, Profile } from './protocol.ts'
import type { Channel } from './transport.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value))
const randomSecret = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
export type Access = 'sync' | 'read' | 'log' | 'edit'
const permissions: Record<Access, Capability[]> = {
  sync: ['sync'],
  read: ['sync', 'decrypt'],
  log: ['sync', 'decrypt', 'entries'],
  edit: ['sync', 'decrypt', 'entries', 'goals'],
}
type PublicKeys = { deviceId: string; signing: JWK; receiving?: JWK }
export type Enrollment = { signing: JWK; receiving?: JWK; public: PublicKeys; access: Access; label: string }
export type Directory = {
  recovery?: { signing: JWK; sealed: string }
  accountId: string
  ownerId: string
  revision: number
  epoch: number
  members: Member[]
  packages: Record<string, string>
}
type Content = Pick<Profile, 'history' | 'secret' | 'timeZone'>
function publicKey(key: JWK): JWK {
  if (key.kty !== 'EC' || key.crv !== 'P-256' || !key.x || !key.y) throw new Error('Invalid public key')
  return { kty: key.kty, crv: key.crv, x: key.x, y: key.y }
}
export async function enrollment(label: string, access: Access): Promise<Enrollment> {
  if (!Object.hasOwn(permissions, access)) throw new Error('Unknown access level')
  const signing = await generateKeyPair('ES256', { extractable: true })
  const receiving = access === 'sync' ? undefined : await generateKeyPair('ECDH-ES', { extractable: true })
  return {
    label: label.trim().slice(0, 48) || 'Device',
    access,
    signing: await exportJWK(signing.privateKey),
    receiving: receiving ? await exportJWK(receiving.privateKey) : undefined,
    public: {
      deviceId: crypto.randomUUID(),
      signing: await exportJWK(signing.publicKey),
      receiving: receiving ? await exportJWK(receiving.publicKey) : undefined,
    },
  }
}
export function member(profile: Profile, id = profile.deviceId) {
  const value = profile.members.find((m) => m.device.deviceId === id)
  if (!value) throw new Error('Unknown device')
  return value
}
function active(profile: Profile, id: string) {
  const m = member(profile, id)
  requireCapability(m.device, profile.accountId, 'sync')
  return m
}
export async function sign(key: JWK, typ: string, data: unknown) {
  return new CompactSign(bytes(data))
    .setProtectedHeader({ alg: 'ES256', typ })
    .sign(await importJWK(key, 'ES256'))
}
export async function verify<T>(key: JWK, typ: string, message: string): Promise<T> {
  const { protectedHeader, payload } = await compactVerify(
    message,
    await importJWK(publicKey(key), 'ES256'),
    { algorithms: ['ES256'] },
  )
  if (protectedHeader.typ !== typ) throw new Error('Unexpected proof')
  return JSON.parse(decoder.decode(payload))
}
async function publish(profile: Profile): Promise<Profile> {
  requireCapability(member(profile).device, profile.accountId, 'manage')
  if (profile.deviceId !== profile.ownerId || !profile.secret || !profile.timeZone)
    throw new Error('Only the original owner can authorize devices')
  const revision = (profile.revision ?? 0) + 1
  const directory: Directory = {
    ownerId: profile.ownerId,
    accountId: profile.accountId,
    revision,
    epoch: profile.epoch,
    members: profile.members.map((m) => ({ ...m, label: '' })),
    packages: {},
  }
  for (const m of profile.members) {
    if (m.device.revokedAt || !m.device.capabilities.includes('decrypt')) continue
    if (!m.receiving) throw new Error('Missing recipient public key')
    const content: Content = { secret: profile.secret, timeZone: profile.timeZone, history: profile.history }
    directory.packages[m.device.deviceId] = await new CompactEncrypt(bytes(content))
      .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
      .encrypt(await importJWK(m.receiving, 'ECDH-ES'))
  }
  if (
    profile.recoveryKey &&
    profile.members.some((m) => !m.device.revokedAt && !m.device.capabilities.includes('decrypt'))
  ) {
    // The storage peer gets only a verifier and a sealed read-only package.
    // Rotate the proof key with each signed directory, including revocations.
    const proof = await generateKeyPair('ES256', { extractable: true })
    directory.recovery = {
      signing: await exportJWK(proof.publicKey),
      sealed: await protect(profile.recoveryKey, 'habit-recovery-v1', {
        signing: await exportJWK(proof.privateKey),
        owner: member(profile).signing,
        accountId: profile.accountId,
        ownerId: profile.ownerId,
        epoch: profile.epoch,
        revision,
        secret: profile.secret,
        timeZone: profile.timeZone,
        history: profile.history,
      }),
    }
  }
  const signed = await sign(profile.signing, 'habit-directory-v1', directory)
  if (signed.length > 1024 * 1024) throw new Error('Membership history too large')
  return { ...profile, revision, directory: signed }
}

export async function enableRecovery(profile: Profile, key: string) {
  if (profile.deviceId !== profile.ownerId) throw new Error('Only the owner can enable storage recovery.')
  if (profile.recoveryKey) return profile
  return publish({ ...profile, recoveryKey: key })
}

export async function createOwner(
  accountId: string,
  timeZone: string,
  label: string,
  recoveryKey?: string,
): Promise<Profile> {
  const keys = await enrollment(label, 'edit')
  const device: Device = {
    accountId,
    deviceId: keys.public.deviceId,
    capabilities: [...permissions.edit, 'manage'],
  }
  return publish({
    accountId,
    timeZone,
    recoveryKey,
    secret: randomSecret(),
    ownerId: device.deviceId,
    deviceId: device.deviceId,
    signing: keys.signing,
    receiving: keys.receiving,
    epoch: 1,
    members: [{ device, label: keys.label, signing: keys.public.signing, receiving: keys.public.receiving }],
  })
}

export async function admit(profile: Profile, keys: PublicKeys, label: string, access: Access) {
  if (
    typeof access !== 'string' ||
    !Object.hasOwn(permissions, access) ||
    typeof keys.deviceId !== 'string' ||
    !/^[-0-9a-f]{36}$/.test(keys.deviceId)
  )
    throw new Error('Invalid enrollment')
  if (profile.members.some((m) => m.device.deviceId === keys.deviceId || m.signing.x === keys.signing.x))
    throw new Error('Already enrolled')
  const device: Device = {
    deviceId: keys.deviceId,
    accountId: profile.accountId,
    capabilities: permissions[access],
  }
  const receiving = access === 'sync' ? undefined : publicKey(keys.receiving!)
  const candidate: Member = { device, label, signing: publicKey(keys.signing), receiving }
  return publish({ ...profile, members: [...profile.members, candidate] })
}

export async function revoke(profile: Profile, id: string, accepted: string[]): Promise<Profile> {
  if (id === profile.ownerId) throw new Error('Keep the owner device')
  const rotate = active(profile, id).device.capabilities.includes('decrypt')
  const members = profile.members.map((m) =>
    m.device.deviceId === id ? { ...m, device: { ...m.device, revokedAt: new Date().toISOString() } } : m,
  )
  if (!rotate) return publish({ ...profile, members })
  if (!profile.secret) throw new Error('Owner key required')
  const history = [...(profile.history ?? []), { epoch: profile.epoch, secret: profile.secret, accepted }]
  return publish({ ...profile, members, epoch: profile.epoch + 1, secret: randomSecret(), history })
}

export async function refresh(profile: Profile, signed: string): Promise<Profile> {
  if (signed === profile.directory) return profile
  const owner = member(profile, profile.ownerId)
  const directory = await verify<Directory>(owner.signing, 'habit-directory-v1', signed)
  if (
    directory.accountId !== profile.accountId ||
    directory.ownerId !== profile.ownerId ||
    !Number.isSafeInteger(directory.revision)
  )
    throw new Error('Different account')
  if (directory.revision < (profile.revision ?? 0)) return profile
  if (directory.revision === profile.revision || directory.epoch < profile.epoch)
    throw new Error('Competing device lists')
  const members = directory.members.map((m) => {
    validateDevice(m.device)
    if (m.device.accountId !== profile.accountId) throw new Error('Invalid membership')
    return {
      ...m,
      label:
        profile.members.find((old) => old.device.deviceId === m.device.deviceId)?.label ||
        'Device ' + m.device.deviceId.slice(0, 6),
    }
  })
  const next: Profile = {
    ...profile,
    revision: directory.revision,
    epoch: directory.epoch,
    members,
    directory: signed,
  }
  const self = active(next, profile.deviceId)
  if (self.signing.x !== profile.signing.x || self.signing.y !== profile.signing.y)
    throw new Error('Wrong device')
  if (!self.device.capabilities.includes('decrypt')) {
    if (directory.packages[profile.deviceId]) throw new Error('Unexpected key package')
    return { ...next, receiving: undefined, secret: undefined, timeZone: undefined, history: undefined }
  }
  if (!profile.receiving) throw new Error('No content identity')
  const { plaintext } = await compactDecrypt(
    directory.packages[profile.deviceId],
    await importJWK(profile.receiving, 'ECDH-ES'),
    { keyManagementAlgorithms: ['ECDH-ES'], contentEncryptionAlgorithms: ['A256GCM'] },
  )
  const content: Content = JSON.parse(decoder.decode(plaintext))
  return { ...next, secret: content.secret, history: content.history, timeZone: content.timeZone }
}

export function pairingCode() {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(12)))
}
const codePattern = /^[a-zA-Z0-9_-]{16}$/
const qrPrefix = 'habit-pair:v1:'

// The scanner can only populate a code for this installation's own server.
// A scan never chooses a remote endpoint or authorizes a device.
export function pairingQR(code: string) {
  if (!codePattern.test(code)) throw new Error('Invalid device code')
  return qrPrefix + code
}
export function readPairingQR(payload: string) {
  const code = payload.slice(qrPrefix.length)
  return payload.startsWith(qrPrefix) && codePattern.test(code) ? code : undefined
}
export async function pairingRoom(code: string) {
  if (!codePattern.test(code)) throw new Error('Enter the 16-character device code.')
  return base64url.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('habit-pair:' + code))),
  )
}
function sendText(link: Channel, value: string) {
  if (!value || value.length > 1024 * 1024) throw new Error('Invalid membership length')
  for (let i = 0; i < value.length; i += 12000) link.send(value.slice(i, i + 12000))
  link.send('end.')
}
async function receiveText(link: Channel) {
  let value = ''
  for (;;) {
    const data = await link.receive()
    if (data === 'end.') return value
    if (!data || value.length + data.length > 1024 * 1024) throw new Error('Invalid membership length')
    value += data
  }
}
type Sponsor = { accountId: string; ownerId: string; signing: JWK; binding: string }
type Request = { keys: PublicKeys; label: string; access: Access; binding: string }
function checkSession(link: Channel, binding: string) {
  if (binding !== link.binding)
    throw new Error('Wrong pairing session. Update and reopen Habit on both devices, then use a new code.')
}
export type HostedOwner = Pick<Sponsor, 'accountId' | 'ownerId' | 'signing'>
export type HostedReservation = { code: string; token: string; expiresAt: number; peer: PublicKeys }
export function sameSigningKey(a: JWK, b: JWK) {
  return JSON.stringify(publicKey(a)) === JSON.stringify(publicKey(b))
}
export type Review = (details: {
  sponsor: HostedOwner
  keys: PublicKeys
  label: string
  access: Access
  comparison: string
}) => Promise<boolean>
async function compare(sponsor: Sponsor, request: Request, review: Review) {
  const digest = await crypto.subtle.digest('SHA-256', bytes([sponsor, request]))
  const text = base64url.encode(new Uint8Array(digest).slice(0, 9))
  if (
    !(await review({
      sponsor,
      keys: request.keys,
      label: request.label,
      access: request.access,
      comparison: text.slice(0, 6) + ' ' + text.slice(6),
    }))
  )
    throw new Error('Pairing cancelled')
}
export async function approve(
  link: Channel,
  profile: Profile,
  review: Review,
  save: (profile: Profile) => Promise<void>,
) {
  const self = active(profile, profile.deviceId)
  requireCapability(self.device, profile.accountId, 'manage')
  const sponsor: Sponsor = {
    accountId: profile.accountId,
    ownerId: profile.deviceId,
    signing: self.signing,
    binding: link.binding,
  }
  link.send(JSON.stringify(sponsor))
  const request: Request = JSON.parse(await link.receive())
  checkSession(link, request.binding)
  if (
    typeof request.access !== 'string' ||
    !Object.hasOwn(permissions, request.access) ||
    typeof request.label !== 'string' ||
    request.label.length > 48
  )
    throw new Error('Invalid joining device')
  await compare(sponsor, request, review)
  if ((await link.receive()) !== 'confirmed') throw new Error('Joining device declined')
  const next = await admit(profile, request.keys, request.label, request.access)
  await save(next)
  sendText(link, next.directory!)
  if ((await link.receive()) !== 'installed')
    throw new Error('Enrollment not confirmed. Review paired devices.')
  return next
}

export async function join(
  link: Channel,
  keys: Enrollment,
  review: Review,
  save: (profile: Profile) => Promise<void>,
) {
  const sponsor: Sponsor = JSON.parse(await link.receive())
  checkSession(link, sponsor.binding)
  const request: Request = {
    keys: keys.public,
    access: keys.access,
    label: keys.label,
    binding: link.binding,
  }
  link.send(JSON.stringify(request))
  await compare(sponsor, request, review)
  link.send('confirmed')
  const profile = await refresh(
    {
      deviceId: keys.public.deviceId,
      accountId: sponsor.accountId,
      ownerId: sponsor.ownerId,
      epoch: 0,
      signing: keys.signing,
      receiving: keys.receiving,
      members: [
        {
          device: {
            deviceId: sponsor.ownerId,
            accountId: sponsor.accountId,
            capabilities: [...permissions.edit, 'manage'],
          },
          signing: sponsor.signing,
          label: 'Owner',
        },
      ],
    },
    await receiveText(link),
  )
  if (JSON.stringify(member(profile).device.capabilities) !== JSON.stringify(permissions[keys.access]))
    throw new Error('Different capabilities')
  await save(profile)
  link.send('installed')
  return profile
}

export async function authenticate(link: Channel, profile: Profile, target?: string, expectedPeer?: string) {
  const self = active(profile, profile.deviceId)
  const proof = await sign(profile.signing, 'habit-channel-v1', {
    binding: link.binding,
    id: profile.deviceId,
    account: profile.accountId,
  })
  if (!target) link.send(proof)
  const remoteProof = await link.receive()
  if (target) {
    await verifyProof(profile, target, link, remoteProof)
    link.send(proof)
    sendText(link, profile.directory!)
  }
  const next = await refresh(profile, await receiveText(link))
  const sender = await verifyProof(next, target ?? expectedPeer, link, remoteProof)
  if (!target) sendText(link, next.directory!)
  if (sender.device.deviceId === self.device.deviceId) throw new Error('Cannot sync with yourself')
  return { profile: next, remote: sender.device }
}

async function verifyProof(profile: Profile, target: string | undefined, link: Channel, proof: string) {
  const id = JSON.parse(decoder.decode(base64url.decode(proof.split('.')[1]))).id
  if (target && id !== target) throw new Error('Unexpected device')
  const sender = active(profile, id)
  const payload = await verify<{ id: string; account: string; binding: string }>(
    sender.signing,
    'habit-channel-v1',
    proof,
  )
  if (payload.account !== profile.accountId || payload.binding !== link.binding || payload.id !== id)
    throw new Error('Peer proof mismatch')
  return sender
}

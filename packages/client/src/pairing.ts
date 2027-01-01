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
import { newRecoveryKey, protect, unlock } from './sealed.ts'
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
type Terms = { kind?: 'agent'; durationMinutes?: number }
function validateTerms({ kind, durationMinutes }: Terms) {
  if (kind !== undefined && kind !== 'agent') throw new Error('Unknown device kind')
  if (durationMinutes === undefined && !kind) return
  if (
    !durationMinutes ||
    !Number.isSafeInteger(durationMinutes) ||
    durationMinutes < 1 ||
    durationMinutes > 1440
  )
    throw new Error('Choose a duration from 1 to 1440 minutes.')
}
export type Enrollment = Terms & {
  signing: JWK
  receiving?: JWK
  public: PublicKeys
  access: Access
  label: string
}
export const maxDirectory = 4 * 1024 * 1024
// Allow control frames in addition to the encrypted directory chunks.
export const maxPairFrames = Math.ceil(maxDirectory / 12000) + 16
export const maxMembers = 128

export type Directory = {
  archive?: { sealed: string; packages: Record<string, string> }
  recovery?: { signing: JWK; sealed: string }
  accountId: string
  ownerId: string
  revision: number
  epoch: number
  members: Member[]
  packages: Record<string, string>
}
type Content = Pick<Profile, 'history' | 'secret' | 'timeZone'> & { archiveKey?: string }
type Archive = { history?: Profile['history']; retired: Member[] }

// Old directories carried the entire cutoff in each encrypted package.
// Keep new packages separate so legacy readers cannot silently omit history.
export async function openArchive(directory: Directory, content: Content) {
  if (!directory.archive && !content.archiveKey) return { history: content.history, retired: [] }
  if (!directory.archive || !content.archiveKey) throw new Error('Missing membership archive')
  const archive = await unlock<Archive>(content.archiveKey, 'habit-membership-v1', directory.archive.sealed)
  for (const { device } of archive.retired) {
    validateDevice(device)
    if (!device.revokedAt || device.accountId !== directory.accountId)
      throw new Error('Invalid retired device')
  }
  return archive
}

function publicKey(key: JWK): JWK {
  if (key.kty !== 'EC' || key.crv !== 'P-256' || !key.x || !key.y) throw new Error('Invalid public key')
  return { kty: key.kty, crv: key.crv, x: key.x, y: key.y }
}
export async function enrollment(label: string, access: Access, terms: Terms = {}): Promise<Enrollment> {
  validateTerms(terms)
  if (!Object.hasOwn(permissions, access)) throw new Error('Unknown access level')
  const signing = await generateKeyPair('ES256', { extractable: true })
  const receiving = access === 'sync' ? undefined : await generateKeyPair('ECDH-ES', { extractable: true })
  return {
    kind: terms.kind,
    durationMinutes: terms.durationMinutes,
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
    members: profile.members.filter((m) => !m.device.revokedAt).map((m) => ({ ...m, label: '' })),
    packages: {},
  }
  // Publish one owner-signed, encrypted copy for all readers and recovery.
  // Retain original grants and signing keys for replay, never receiving keys.
  const retired = profile.members
    .filter((m) => m.device.revokedAt)
    .map(({ device, signing }) => ({ device, signing, label: '' }))
  const archiveKey = retired.length || profile.history?.length ? newRecoveryKey() : undefined
  if (archiveKey) {
    directory.archive = {
      sealed: await protect(archiveKey, 'habit-membership-v1', { history: profile.history, retired }),
      packages: {},
    }
  }
  const packages = directory.archive?.packages ?? directory.packages
  const content: Content = { secret: profile.secret, timeZone: profile.timeZone, archiveKey }
  for (const m of directory.members) {
    if (
      (m.device.expiresAt && Date.parse(m.device.expiresAt) <= Date.now()) ||
      !m.device.capabilities.includes('decrypt')
    )
      continue
    if (!m.receiving) throw new Error('Missing recipient public key')
    packages[m.device.deviceId] = await new CompactEncrypt(bytes(content))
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
      sealed: await protect(profile.recoveryKey, archiveKey ? 'habit-recovery-v2' : 'habit-recovery-v1', {
        signing: await exportJWK(proof.privateKey),
        owner: member(profile).signing,
        accountId: profile.accountId,
        ownerId: profile.ownerId,
        epoch: profile.epoch,
        revision,
        ...content,
      }),
    }
  }
  const signed = await sign(profile.signing, 'habit-directory-v1', directory)
  if (signed.length > maxDirectory) throw new Error('Membership history too large')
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

export async function admit(
  profile: Profile,
  keys: PublicKeys,
  label: string,
  access: Access,
  terms: Terms = {},
) {
  validateTerms(terms)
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
    ...(terms.kind && { kind: terms.kind }),
    ...(terms.durationMinutes && {
      expiresAt: new Date(Date.now() + terms.durationMinutes * 60000).toISOString(),
    }),
  }
  if (profile.members.filter((m) => !m.device.revokedAt).length >= maxMembers)
    throw new Error('Device directory is full.')
  const receiving = access === 'sync' ? undefined : publicKey(keys.receiving!)
  const candidate: Member = { device, label, signing: publicKey(keys.signing), receiving }
  return publish({ ...profile, members: [...profile.members, candidate] })
}

export async function revoke(profile: Profile, id: string, accepted: string[]): Promise<Profile> {
  if (id === profile.ownerId) throw new Error('Keep the owner device')
  const target = member(profile, id).device
  if (target.revokedAt) throw new Error('Device already revoked')
  const rotate = target.capabilities.includes('decrypt')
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
  const packages = directory.archive?.packages ?? directory.packages
  if (!self.device.capabilities.includes('decrypt')) {
    if (packages[profile.deviceId]) throw new Error('Unexpected key package')
    return { ...next, receiving: undefined, secret: undefined, timeZone: undefined, history: undefined }
  }
  if (!profile.receiving) throw new Error('No content identity')
  const { plaintext } = await compactDecrypt(
    packages[profile.deviceId],
    await importJWK(profile.receiving, 'ECDH-ES'),
    { keyManagementAlgorithms: ['ECDH-ES'], contentEncryptionAlgorithms: ['A256GCM'] },
  )
  const content: Content = JSON.parse(decoder.decode(plaintext))
  const { history, retired } = await openArchive(directory, content)
  return {
    ...next,
    members: [...members, ...retired],
    secret: content.secret,
    history,
    timeZone: content.timeZone,
  }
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
  return (
    'habit-pair-v2-' +
    base64url.encode(
      new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('habit-pair-v2:' + code))),
    )
  )
}
async function sendText(link: Channel, value: string) {
  if (!value || value.length > maxDirectory) throw new Error('Invalid membership length')
  for (let i = 0; i < value.length; i += 12000) await link.send(value.slice(i, i + 12000))
  await link.send('end.')
}
async function receiveText(link: Channel) {
  let value = ''
  for (;;) {
    const data = await link.receive()
    if (data === 'end.') return value
    if (!data || value.length + data.length > maxDirectory) throw new Error('Invalid membership length')
    value += data
  }
}
type Sponsor = {
  agentProof?: boolean
  temporary?: boolean
  accountId: string
  ownerId: string
  signing: JWK
  binding: string
}
type Request = Terms & {
  membershipArchive?: boolean
  agentProof?: boolean
  keys: PublicKeys
  label: string
  access: Access
  binding: string
}
function checkSession(link: Channel, binding: string) {
  if (binding !== link.binding)
    throw new Error('Wrong pairing session. Update and reopen Habit on both devices, then use a new code.')
}
export type Review = (
  details: Terms & { label: string; access: Access; comparison: string },
) => Promise<boolean | { durationMinutes: number }>
// The random device code never reaches signaling. Both peers prove possession
// over the complete request and encrypted session binding before admitting an agent.
async function agentProof(
  link: Channel,
  code: string | undefined,
  sponsor: Sponsor,
  request: Request,
  role: 'owner' | 'agent',
) {
  if (!code || !codePattern.test(code) || sponsor.agentProof !== true || request.agentProof !== true)
    throw new Error('Update Habit and download the latest CLI before pairing an agent.')
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(code),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
  const transcript = (sender: string) => bytes(['habit-agent-pair-v1', sender, sponsor, request])
  const proof = await crypto.subtle.sign('HMAC', key, transcript(role))
  return {
    async send() {
      await link.send(base64url.encode(new Uint8Array(proof)))
    },
    async verify() {
      const remote = await link.receive()
      const peer = role === 'owner' ? 'agent' : 'owner'
      if (
        !/^[\w-]{43}$/.test(remote) ||
        !(await crypto.subtle.verify('HMAC', key, new Uint8Array(base64url.decode(remote)), transcript(peer)))
      )
        throw new Error('Agent verification failed. Request a fresh device code.')
    },
  }
}

async function compare(sponsor: Sponsor, request: Request, review: Review) {
  const digest = await crypto.subtle.digest('SHA-256', bytes([sponsor, request]))
  const text = base64url.encode(new Uint8Array(digest).slice(0, 9))
  const choice = await review({
    label: request.label,
    access: request.access,
    kind: request.kind,
    durationMinutes: request.durationMinutes,
    comparison: text.slice(0, 6) + ' ' + text.slice(6),
  })
  if (!choice) throw new Error('Pairing cancelled')
  const durationMinutes = choice === true ? request.durationMinutes : choice.durationMinutes
  if (request.durationMinutes && (!durationMinutes || durationMinutes > request.durationMinutes))
    throw new Error('Cannot extend requested access')
  return { kind: request.kind, durationMinutes }
}
export async function approve(
  link: Channel,
  profile: Profile,
  review: Review,
  save: (profile: Profile) => Promise<void>,
  code?: string,
) {
  const self = active(profile, profile.deviceId)
  requireCapability(self.device, profile.accountId, 'manage')
  const sponsor: Sponsor = {
    temporary: true,
    agentProof: !!code,
    accountId: profile.accountId,
    ownerId: profile.deviceId,
    signing: self.signing,
    binding: link.binding,
  }
  await link.send(JSON.stringify(sponsor))
  const request: Request = JSON.parse(await link.receive())
  checkSession(link, request.binding)
  if (
    typeof request.access !== 'string' ||
    !Object.hasOwn(permissions, request.access) ||
    typeof request.label !== 'string' ||
    request.label.length > 48
  )
    throw new Error('Invalid joining device')
  validateTerms(request)
  if (
    request.membershipArchive !== true &&
    (profile.history?.length || profile.members.some((m) => m.device.revokedAt))
  )
    throw new Error('Update Habit on the joining device before pairing with this account.')
  const proof = request.kind === 'agent' ? await agentProof(link, code, sponsor, request, 'owner') : undefined
  await proof?.verify()
  const terms = await compare(sponsor, request, review)
  // Require a live acknowledgement after the owner approves, before saving.
  await proof?.send()
  if ((await link.receive()) !== 'confirmed') throw new Error('Joining device declined')
  const next = await admit(profile, request.keys, request.label, request.access, terms)
  await save(next)
  await sendText(link, next.directory!)
  if ((await link.receive()) !== 'installed')
    throw new Error('Enrollment not confirmed. Review paired devices.')
  return next
}

export async function join(
  link: Channel,
  keys: Enrollment,
  review: Review,
  save: (profile: Profile) => Promise<void>,
  code?: string,
) {
  const sponsor: Sponsor = JSON.parse(await link.receive())
  checkSession(link, sponsor.binding)
  if (keys.durationMinutes && sponsor.temporary !== true)
    throw new Error('Update the owner device before requesting temporary access.')
  if (keys.kind === 'agent' && (!code || sponsor.agentProof !== true))
    throw new Error('Update and reopen Habit before pairing an agent.')
  const request: Request = {
    membershipArchive: true,
    agentProof: keys.kind === 'agent' ? true : undefined,
    keys: keys.public,
    kind: keys.kind,
    durationMinutes: keys.durationMinutes,
    access: keys.access,
    label: keys.label,
    binding: link.binding,
  }
  await link.send(JSON.stringify(request))
  if (keys.kind === 'agent') {
    const proof = await agentProof(link, code, sponsor, request, 'agent')
    await proof.send()
    await proof.verify()
  } else await compare(sponsor, request, review)
  await link.send('confirmed')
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
  const granted = member(profile).device
  if (granted.kind !== keys.kind || (keys.durationMinutes && !granted.expiresAt))
    throw new Error('Unexpected device terms')
  if (JSON.stringify(granted.capabilities) !== JSON.stringify(permissions[keys.access]))
    throw new Error('Different capabilities')
  await save(profile)
  await link.send('installed')
  return profile
}

export async function authenticate(link: Channel, profile: Profile, target?: string, expectedPeer?: string) {
  const self = active(profile, profile.deviceId)
  const proof = await sign(profile.signing, 'habit-channel-v1', {
    binding: link.binding,
    id: profile.deviceId,
    account: profile.accountId,
  })
  if (!target) await link.send(proof)
  const remoteProof = await link.receive()
  if (target) {
    await verifyProof(profile, target, link, remoteProof)
    await link.send(proof)
    await sendText(link, profile.directory!)
  }
  const next = await refresh(profile, await receiveText(link))
  const sender = await verifyProof(next, target ?? expectedPeer, link, remoteProof)
  if (!target) await sendText(link, next.directory!)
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

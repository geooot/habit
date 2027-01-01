import { decodeProtectedHeader, type JWK } from 'jose'
import { requireCapability } from '@habit/domain'
import { prepareRestore, verifiedArchive } from './backup.ts'
import { maxBackupBytes, unlock } from './sealed.ts'
import { maxDirectory, openArchive, member, sign, verify, type Directory } from './pairing.ts'
import type { Profile } from './protocol.ts'
import type { Installation } from './session.ts'
import { endpoint, type Channel } from './transport.ts'

type Package = Pick<Profile, 'secret' | 'timeZone' | 'history' | 'epoch' | 'accountId' | 'signing'> & {
  archiveKey?: string
  owner: JWK
  ownerId: string
  revision: number
}
type Request = { binding: string; id: string; revision: number }
type Receipt = Request & { savedAt: string; length: number }

export function recoveryRoom(id: string) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))
    throw new Error('Enter the full storage peer ID.')
  return 'habit-recovery-v1-' + id
}

// Stop-and-wait keeps the relay queue bounded, including on a slow phone.
// The final acknowledgement lets the sender close the channel safely.
const chunk = 12000
async function send(link: Channel, data: string) {
  if (data.length > maxBackupBytes) throw new Error('Backup exceeds transfer limit.')
  for (let i = 0; i < data.length; i += chunk) {
    await link.send(data.slice(i, i + chunk))
    if ((await link.receive()) !== 'ack') throw new Error('Invalid backup acknowledgement.')
  }
  await link.send('!')
  if ((await link.receive()) !== 'ack') throw new Error('Incomplete backup.')
}
async function read(link: Channel, limit: number) {
  let data = ''
  for (;;) {
    const part = await link.receive()
    if (part === '!') {
      await link.send('ack')
      return data
    }
    if (!part || part.length > chunk || data.length + part.length > limit)
      throw new Error('Invalid backup frame.')
    data += part
    await link.send('ack')
  }
}

function storage(profile: Profile, id: string) {
  const peer = member(profile, id)
  requireCapability(peer.device, profile.accountId, 'sync')
  if (peer.device.capabilities.includes('decrypt')) throw new Error('Expected a sync-only storage peer.')
  return peer
}

// This API has no upload path. The caller receives only an opaque key package
// until it proves possession of its signing key on this specific channel.
export async function serveBackup(state: Installation, link: Channel) {
  const { profile, peer, lastSync } = state
  const id = profile.deviceId
  storage(profile, id)
  const directory = await verify<Directory>(
    member(profile, profile.ownerId).signing,
    'habit-directory-v1',
    profile.directory!,
  )
  if (!directory.recovery || !lastSync) {
    await send(link, '')
    return
  }
  const { sealed, signing } = directory.recovery
  await send(link, sealed)
  const proof = await verify<Request>(signing, 'habit-recovery-request-v1', await link.receive())
  if (proof.binding !== link.binding || proof.id !== id || proof.revision !== directory.revision)
    throw new Error('Wrong recovery session.')
  const receipt = await sign(profile.signing, 'habit-recovery-response-v1', {
    binding: link.binding,
    id,
    revision: directory.revision,
    savedAt: lastSync,
    length: peer.update.length,
  })
  await send(link, profile.directory!)
  await link.send(receipt)
  await send(link, peer.update)
}

export async function recoverBackup(id: string, key: string, link: Channel) {
  const sealed = await read(link, maxDirectory)
  if (!sealed) throw new Error('No recovery data available. Sync the owner with this peer first.')
  const format =
    decodeProtectedHeader(sealed).typ === 'habit-recovery-v2' ? 'habit-recovery-v2' : 'habit-recovery-v1'
  const pkg = await unlock<Package>(key, format, sealed)
  const { owner, ownerId, accountId, epoch, revision } = pkg
  await link.send(
    await sign(pkg.signing, 'habit-recovery-request-v1', { binding: link.binding, id, revision }),
  )
  const signed = await read(link, maxDirectory)
  const directory = await verify<Directory>(owner, 'habit-directory-v1', signed)
  if (
    directory.recovery?.sealed !== sealed ||
    directory.ownerId !== ownerId ||
    directory.accountId !== accountId ||
    directory.epoch !== epoch ||
    directory.revision !== revision
  )
    throw new Error('Backup does not match the signed device list.')
  // Read the journal with the public owner identity. No owner private key is
  // present in this package, and this temporary profile is never installed.
  const { history, retired } = await openArchive(directory, pkg)
  const profile: Profile = {
    accountId,
    epoch,
    deviceId: ownerId,
    ownerId,
    signing: owner,
    members: [...directory.members, ...retired],
    secret: pkg.secret,
    timeZone: pkg.timeZone,
    history,
  }
  const peer = storage(profile, id)
  const proof = await verify<Receipt>(peer.signing, 'habit-recovery-response-v1', await link.receive())
  if (proof.id !== id || proof.binding !== link.binding || proof.revision !== revision)
    throw new Error('Could not verify this storage peer.')
  if (!Number.isSafeInteger(proof.length) || proof.length < 0 || proof.length > maxBackupBytes)
    throw new Error('Invalid backup size.')
  const update = await read(link, proof.length)
  if (update.length !== proof.length) throw new Error('Incomplete backup.')
  const archive = await verifiedArchive(
    { profile, peer: { version: 1, accountId: update ? accountId : undefined, update } },
    proof.savedAt,
  )
  return prepareRestore(archive)
}

// A restore requires both endpoints online. Relay the existing sealed backup
// protocol over WSS and bind each proof to fresh challenges from both ends.
export async function recoveryChannel(
  server: string,
  id: string,
  requester: boolean,
  signal: AbortSignal,
): Promise<Channel> {
  signal.throwIfAborted()
  const socket = new WebSocket(endpoint(server, recoveryRoom(id)))
  const nonce = crypto.randomUUID()
  const queue: string[] = []
  let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
  let closed = false
  let timer = setTimeout(close, 120000)
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    waiting?.reject(new Error('Storage peer disconnected.'))
    socket.close()
  }
  signal.addEventListener('abort', close, { once: true })
  socket.onclose = socket.onerror = close
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string' || data.length > 16384 || queue.length >= 8) return close()
    if (waiting) {
      waiting.resolve(data)
      waiting = undefined
    } else queue.push(data)
  }
  function send(data: string) {
    socket.send(data)
  }
  async function receive() {
    if (queue.length) return queue.shift()!
    if (closed || waiting) throw new Error('Storage channel unavailable.')
    waiting = Promise.withResolvers<string>()
    return waiting.promise
  }
  try {
    if ((await receive()) !== 'ready') throw new Error('Storage peer unavailable.')
    // Match the relay's fresh transfer window after waiting for a requester.
    clearTimeout(timer)
    timer = setTimeout(close, 120000)
    send(nonce)
    const remote = await receive()
    if (!/^[0-9a-f-]{36}$/.test(remote) || remote === nonce) throw new Error('Invalid recovery session.')
    const binding = JSON.stringify([
      'habit-restore-v1',
      id,
      ...(requester ? [nonce, remote] : [remote, nonce]),
    ])
    return { binding, close, send, receive }
  } catch (error) {
    close()
    throw error
  }
}

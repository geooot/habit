import { base64url } from 'jose'
import { maxPairFrames, pairingRoom } from './pairing.ts'
import type { Link } from './protocol.ts'

export type Channel = Link & { binding: string; close(): void }
export function serverOrigin(server: string) {
  const url = new URL(server)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error('Use a signaling origin without credentials or a path.')
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('Use HTTPS or loopback HTTP for signaling.')
  return url
}

export function endpoint(server: string, room: string) {
  const url = serverOrigin(server)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(room)) throw new Error('Invalid rendezvous')
  url.pathname = '/signal/' + room
  return url.href
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const curve = { name: 'ECDH', namedCurve: 'P-256' }
const verificationError = () => new Error('Pairing verification failed. Request a fresh device code.')

// Use ephemeral keys so recording the relay traffic and later learning the
// code does not reveal the exchange. Authenticate both keys, their roles and
// the room before sending any device details. The relay never gets the code.
async function secureChannel(
  wire: Link,
  close: () => void,
  code: string,
  room: string,
  owner: boolean,
): Promise<Channel> {
  const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits'])
  const local = base64url.encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  await wire.send(local)
  const remote = await wire.receive()
  if (!/^[\w-]{87}$/.test(remote) || remote === local) throw verificationError()
  const raw = new Uint8Array(base64url.decode(remote))
  if (raw[0] !== 4 || base64url.encode(raw) !== remote) throw verificationError()
  const publicKey = await crypto.subtle.importKey('raw', raw, curve, false, [])
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, pair.privateKey, 256)
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  const binding = JSON.stringify(['habit-pair-v2', room, ...(owner ? [local, remote] : [remote, local])])
  const key = (fromOwner: boolean, usage: 'encrypt' | 'decrypt') =>
    crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: encoder.encode(code),
        info: encoder.encode(JSON.stringify([binding, fromOwner ? 'owner' : 'joining'])),
      },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage],
    )
  const [outgoing, incoming] = await Promise.all([key(owner, 'encrypt'), key(!owner, 'decrypt')])
  // Implicit sequence numbers on an ordered WebSocket authenticate order and
  // prevent reuse. Each direction has a distinct key, fresh for this session.
  function nonce(index: number) {
    if (index >= maxPairFrames) throw verificationError()
    const iv = new Uint8Array(12)
    new DataView(iv.buffer).setUint32(8, index)
    return { name: 'AES-GCM', iv }
  }
  let sent = 0,
    received = 0
  const channel: Channel = {
    binding,
    close,
    async send(data) {
      try {
        const bytes = encoder.encode(data)
        if (bytes.length > 12000) throw new Error('Pairing frame too large.')
        const sealed = await crypto.subtle.encrypt(nonce(sent++), outgoing, bytes)
        await wire.send(base64url.encode(new Uint8Array(sealed)))
      } catch (error) {
        close()
        throw error
      }
    },
    async receive() {
      const frame = await wire.receive()
      try {
        const sealed = new Uint8Array(base64url.decode(frame))
        if (base64url.encode(sealed) !== frame) throw verificationError()
        const bytes = await crypto.subtle.decrypt(nonce(received++), incoming, sealed)
        return decoder.decode(bytes)
      } catch {
        close()
        throw verificationError()
      }
    },
  }
  await channel.send('ready')
  if ((await channel.receive()) !== 'ready') throw verificationError()
  return channel
}

export async function connect(
  server: string,
  code: string,
  owner: boolean,
  signal?: AbortSignal,
  timeout = 20000,
  onListening?: () => void,
): Promise<Channel> {
  const room = await pairingRoom(code)
  signal?.throwIfAborted()
  const socket = new WebSocket(endpoint(server, room))
  if (onListening) socket.addEventListener('open', onListening, { once: true })
  const inbox: string[] = []
  let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
  let failure: Error | undefined
  const abort = () => close(new Error('Connection cancelled'))
  let timer = setTimeout(
    () => close(new Error('No peer available. Check the code, connection and server.')),
    timeout,
  )
  function close(error = new Error('Peer disconnected. Request a fresh device code.')) {
    if (failure) return
    failure = error
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    waiting?.reject(error)
    socket.close()
  }
  signal?.addEventListener('abort', abort, { once: true })
  socket.onerror = () =>
    close(new Error('Could not reach the pairing server. Update Habit and check your connection.'))
  socket.onclose = () => close()
  socket.onmessage = ({ data }) => {
    if (failure) return
    if (typeof data !== 'string' || data.length > 16384 || inbox.length >= maxPairFrames)
      return close(verificationError())
    if (!waiting) inbox.push(data)
    else {
      waiting.resolve(data)
      waiting = undefined
    }
  }
  const wire: Link = {
    send(data) {
      if (failure) throw failure
      if (socket.readyState !== WebSocket.OPEN) throw new Error('Pairing connection closed.')
      socket.send(data)
    },
    async receive() {
      signal?.throwIfAborted()
      if (inbox.length) return inbox.shift()!
      if (failure) throw failure
      if (waiting) throw new Error('Already waiting for a pairing message.')
      waiting = Promise.withResolvers<string>()
      return waiting.promise
    },
  }
  try {
    if ((await wire.receive()) !== 'ready') throw verificationError()
    clearTimeout(timer)
    timer = setTimeout(() => close(new Error('Pairing expired. Request a fresh device code.')), 120000)
    return await secureChannel(wire, close, code, room, owner)
  } catch (error) {
    close()
    if (error instanceof DOMException && error.name !== 'AbortError') throw verificationError()
    throw error
  }
}

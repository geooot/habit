import { base64url, decodeProtectedHeader } from 'jose'
import * as Y from 'yjs'
import type { Link } from './protocol.ts'

// A replica contains no author keys, operation IDs or decrypted changes. Yjs
// orders the transport records. The application orders the signed operations.
export type PeerState = { version: 1; accountId?: string; update: string }
export function emptyPeer(): PeerState {
  return { version: 1, update: '' }
}

export function messages(doc: Y.Doc) {
  return doc.getArray<string>('messages')
}

function envelope(value: unknown) {
  if (typeof value !== 'string' || !/^[\w-]+\.\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/.test(value)) return false
  const header = decodeProtectedHeader(value)
  return (
    header.alg === 'dir' &&
    header.enc === 'A256GCM' &&
    header.typ === 'habit-journal' &&
    typeof header.kid === 'string' &&
    /^\d+$/.test(header.kid) &&
    Object.keys(header).length === 4
  )
}

function apply(doc: Y.Doc, update: Uint8Array) {
  const decoded = Y.decodeUpdate(update)
  if (decoded.ds.clients.size) throw new Error('Journal deletions are forbidden')
  for (const item of decoded.structs) {
    if (
      !(item instanceof Y.Item) ||
      item.parentSub !== null ||
      (item.parent !== null && String(item.parent) !== 'messages') ||
      !(item.content instanceof Y.ContentAny) ||
      !item.content.getContent().every(envelope)
    )
      throw new Error('Expected encrypted journal items')
  }
  Y.applyUpdate(doc, update)
  // Never acknowledge a delta whose underlying Yjs dependencies were omitted.
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('Incomplete replica update')
}

export function openPeer(state: PeerState, accountId: string) {
  if (
    state.version !== 1 ||
    typeof state.update !== 'string' ||
    (state.update ? state.accountId !== accountId : state.accountId !== undefined)
  )
    throw new Error('Invalid replica or wrong account')
  const doc = new Y.Doc({ gc: false })
  if (state.update) apply(doc, base64url.decode(state.update))
  return doc
}

export function savePeer(doc: Y.Doc, accountId: string): PeerState {
  if (!messages(doc).length) return emptyPeer()
  return { version: 1, accountId, update: base64url.encode(Y.encodeStateAsUpdate(doc)) }
}

const chunk = 12_000
const limit = 16 * 1024 * 1024

// Each side sends one bounded frame and waits for the other. The shorter
// sender keeps acknowledging frames until both directions have finished.
async function swap(link: Link, bytes: Uint8Array) {
  if (bytes.length > limit) throw new Error('Replica delta exceeds size limit')
  const data = base64url.encode(bytes)
  let inbound = ''
  let done = false
  for (let offset = 0; ; offset += chunk) {
    const part = data.slice(offset, offset + chunk)
    link.send(part || '.')
    const received = await link.receive()
    if (received === '.') done = true
    else {
      if (
        done ||
        received.length > chunk ||
        !/^[\w-]+$/.test(received) ||
        inbound.length + received.length > Math.ceil((limit * 4) / 3)
      )
        throw new Error('Invalid replica frame')
      inbound += received
    }
    if (!part && done) return base64url.decode(inbound)
  }
}

export async function merge(doc: Y.Doc, link: Link) {
  const vector = await swap(link, Y.encodeStateVector(doc))
  const delta = Y.encodeStateAsUpdate(doc, vector)
  apply(doc, await swap(link, delta))
}

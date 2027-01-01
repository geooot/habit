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

function decode(update: Uint8Array) {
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
  return decoded.structs
}

function apply(doc: Y.Doc, update: Uint8Array) {
  decode(update)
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

// A local edit only needs the new Yjs structs. Keep immutable snapshots for
// in-flight syncs and materialize the full wire format only when requested.
const increments = new WeakMap<
  PeerState,
  { base: PeerState; delta: string; before: Uint8Array; after: Uint8Array }
>()
export function checkpoint(doc: Y.Doc) {
  return Y.encodeStateVector(doc)
}

export function appendPeer(doc: Y.Doc, accountId: string, base: PeerState, vector: Uint8Array): PeerState {
  const delta = base64url.encode(Y.encodeStateAsUpdate(doc, vector))
  let full: string | undefined
  const next: PeerState = Object.freeze({
    version: 1 as const,
    accountId,
    get update() {
      if (full !== undefined) return full
      const parts: string[] = []
      let cursor = next
      for (let part = increments.get(cursor); part; part = increments.get(cursor)) {
        parts.push(part.delta)
        cursor = part.base
      }
      if (cursor.update) parts.push(cursor.update)
      full = restorePeer(accountId, parts.reverse()).update
      increments.delete(next)
      return full
    },
  })
  increments.set(next, {
    base: Object.isFrozen(base) ? base : { ...base },
    delta,
    before: vector,
    after: checkpoint(doc),
  })
  return next
}

// A vector describes Yjs structs, never the decrypted operation contents.
// The recipient can already have some changes from another device. Earlier
// packets still in its ordered inbox will arrive before the next delta.
export function peerVector(peer: PeerState) {
  const part = increments.get(peer)
  if (part) return base64url.encode(part.after)
  return base64url.encode(
    peer.update
      ? Y.encodeStateVectorFromUpdate(base64url.decode(peer.update))
      : Y.encodeStateVector(new Map()),
  )
}

export function coversVector(received: string, expected: string) {
  const clocks = Y.decodeStateVector(base64url.decode(received))
  for (const [id, clock] of Y.decodeStateVector(base64url.decode(expected)))
    if ((clocks.get(id) ?? 0) < clock) return false
  return true
}

export function missingUpdates(peer: PeerState, received?: string, queued?: string) {
  const clocks = new Map<number, number>()
  for (const vector of [received, queued]) {
    if (!vector) continue
    for (const [id, clock] of Y.decodeStateVector(base64url.decode(vector)))
      clocks.set(id, Math.max(clock, clocks.get(id) ?? 0))
  }
  if (!clocks.size) return peer.update
  // In the common case the recipient has the prefix from the last save.
  // Diff the local append without materializing the rest of the journal.
  const part = increments.get(peer)
  const covers = (vector: Uint8Array) => {
    for (const [id, clock] of Y.decodeStateVector(vector)) if ((clocks.get(id) ?? 0) < clock) return false
    return true
  }
  if (part && covers(part.after)) return ''
  const source = part && covers(part.before) ? part.delta : peer.update
  if (!source) return ''
  const delta = Y.diffUpdate(base64url.decode(source), Y.encodeStateVector(clocks))
  return Y.parseUpdateMeta(delta).to.size ? base64url.encode(delta) : ''
}

export class InvalidDelta extends Error {}

export function receiveUpdate(peer: PeerState, accountId: string, update: string) {
  if (!update) return peer
  const doc = openPeer(peer, accountId)
  const vector = checkpoint(doc)
  const count = messages(doc).length
  try {
    apply(doc, base64url.decode(update))
  } catch (cause) {
    throw new InvalidDelta('Cannot apply incoming journal update', { cause })
  }
  return messages(doc).length === count ? peer : appendPeer(doc, accountId, peer, vector)
}

export function peerDelta(base: PeerState, next: PeerState) {
  if (base === next) return ''
  const part = increments.get(next)
  if (part && (part.base === base || part.base.update === base.update)) return part.delta
  if (base.update === next.update) return ''
  return missingUpdates(next, peerVector(base))
}

// Only for authenticated local updates already validated at commit time.
// Inspect new structs without constructing a document for the entire prefix.
export function checkpointTail(vector: number[], updates: string[]) {
  const clocks = Y.decodeStateVector(Uint8Array.from(vector))
  const items: string[] = []
  for (const update of updates) {
    for (const item of decode(base64url.decode(update))) {
      if (!(item instanceof Y.Item) || (clocks.get(item.id.client) ?? 0) !== item.id.clock)
        throw new Error('Discontinuous checkpoint tail')
      clocks.set(item.id.client, item.id.clock + item.length)
      for (const value of item.content.getContent()) items.push(value)
    }
  }
  return items
}

export function applyTail(doc: Y.Doc, updates: string[]) {
  for (const update of updates) if (update) apply(doc, base64url.decode(update))
}

export function restorePeer(accountId: string, updates: string[]) {
  const doc = new Y.Doc({ gc: false })
  applyTail(doc, updates)
  return savePeer(doc, accountId)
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
    await link.send(part || '.')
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

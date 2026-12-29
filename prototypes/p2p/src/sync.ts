import * as Y from 'yjs'
import { base64url, decodeProtectedHeader } from 'jose'

export interface Link {
  send: (data: string) => void
  receive: () => Promise<string>
}

function isEnvelope(value: unknown) {
  if (typeof value !== 'string' || !/^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return false
  const header = decodeProtectedHeader(value)
  return header.alg === 'dir' && header.enc === 'A256GCM'
}

function apply(doc: Y.Doc, data: string) {
  const update = base64url.decode(data)
  // The blind peer can check framing, never authorship or domain validity.
  // Undo appends a new signed event. A Yjs deletion is never valid here.
  const decoded = Y.decodeUpdate(update)
  if (decoded.ds.clients.size) throw new Error('Unexpected deletion')
  for (const item of decoded.structs) {
    if (
      !(item instanceof Y.Item) ||
      item.parentSub !== null ||
      (item.parent !== null && String(item.parent) !== 'messages') ||
      !(item.content instanceof Y.ContentAny) ||
      !item.content.getContent().every(isEnvelope)
    )
      throw new Error('Only encrypted journal items are permitted')
  }
  Y.applyUpdate(doc, update)
}

const chunk = 12000
const limit = 1024 * 1024
function sendUpdate(link: Link, update: Uint8Array) {
  if (update.length > limit) throw new Error('Delta too large for prototype')
  const text = base64url.encode(update)
  for (let i = 0; i < text.length; i += chunk) link.send(text.slice(i, i + chunk))
  link.send('end.')
}

async function receiveUpdate(link: Link) {
  let data = ''
  for (;;) {
    const part = await link.receive()
    if (part === 'end.') return data
    if (!part.length || part.length > chunk || data.length + part.length > Math.ceil((limit * 4) / 3))
      throw new Error('Invalid delta length')
    data += part
  }
}

export async function exchange(doc: Y.Doc, link: Link, commit?: (doc: Y.Doc) => void) {
  link.send(base64url.encode(Y.encodeStateVector(doc)))
  const vector = base64url.decode(await link.receive())
  const update = Y.encodeStateAsUpdate(doc, vector)
  sendUpdate(link, update)
  apply(doc, await receiveUpdate(link))
  commit?.(doc)
  link.send(commit ? 'stored' : 'received')
  const ack = await link.receive()
  if (ack !== 'received' && ack !== 'stored') throw new Error('Missing acknowledgement')
  return { sent: update.length, ack }
}

import { requireCapability, type Device } from '@habit/client'
import * as Y from 'yjs'
import { applyEncryptedUpdate, type Replica } from './sync.ts'

// A store is scoped to a single replica. A write resolves only after the new
// blob is durable. The prototype serializes sessions with one writer per blob.
export interface BlobStore {
  read(): Promise<Uint8Array | undefined>
  write(bytes: Uint8Array): Promise<void>
}

export async function openReplica(device: Device, store: BlobStore): Promise<Replica> {
  requireCapability(device, device.accountId, 'sync')
  const doc = new Y.Doc()
  const bytes = await store.read()
  if (bytes) applyEncryptedUpdate(doc, bytes)
  return { device, doc, commit: (bytes) => store.write(bytes) }
}

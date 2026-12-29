import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { applyOperation, createSnapshot, type Operation, type Snapshot } from '@habit/client'
import { createStorageKey, seal, unseal, type Sealed } from './local-crypto'

type Profile = { accountId: string; timeZone: string }
interface Preview extends DBSchema {
  profile: { key: string; value: Profile | Sealed }
  journal: { key: number; value: Operation | Sealed }
  keys: { key: string; value: CryptoKey }
}

function location(accountId: string, sequence: number) {
  return 'journal/' + accountId + '/' + sequence
}

async function readState(db: IDBPDatabase<Preview>): Promise<{ key: CryptoKey; initial: Snapshot }> {
  const tx = db.transaction(['profile', 'journal', 'keys'], 'readonly')
  const [key, home, records, sequence] = await Promise.all([
    tx.objectStore('keys').get('local'),
    tx.objectStore('profile').get('home'),
    tx.objectStore('journal').getAll(),
    tx.objectStore('journal').getAllKeys(),
  ])
  await tx.done
  if (sequence.some((id, i) => id !== i + 1)) throw new Error('Incomplete local journal')
  if (key) {
    if (!home || !('format' in home)) throw new Error('Missing encrypted profile')
    const profile = await unseal<Profile>(key, 'profile', home)
    const operations = await Promise.all(
      records.map((record, i) => {
        if (!('format' in record)) throw new Error('Unexpected unencrypted operation')
        return unseal<Operation>(key, location(profile.accountId, i + 1), record)
      }),
    )
    return { key, initial: replay(profile, operations) }
  }

  // A missing key must never cause an encrypted store to be reinitialized.
  if ((home && 'format' in home) || (!home && records.length)) throw new Error('Missing local key or profile')
  const profile = home ?? {
    accountId: crypto.randomUUID(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
  const operations = records.map((record) => {
    if ('format' in record) throw new Error('Missing local key')
    return record
  })
  const initial = replay(profile, operations)
  const local = await createStorageKey()
  const encryptedHome = await seal(local, 'profile', profile)
  const encrypted = await Promise.all(
    operations.map((op, i) => seal(local, location(profile.accountId, i + 1), op)),
  )

  // Upgrading to database version 2 excludes v1 writers. Prepare ciphertext
  // outside the transaction, then install the key and every record atomically.
  // If another tab won initialization, use its profile and key instead.
  const write = db.transaction(['profile', 'journal', 'keys'], 'readwrite')
  if (await write.objectStore('keys').get('local')) {
    await write.done
    return readState(db)
  }
  await Promise.all([
    write.objectStore('keys').add(local, 'local'),
    write.objectStore('profile').put(encryptedHome, 'home'),
    ...encrypted.map((record, i) => write.objectStore('journal').put(record, i + 1)),
    write.done,
  ])
  return { key: local, initial }
}

function replay(profile: Profile, operations: Operation[]) {
  const snapshot = operations.reduce(applyOperation, createSnapshot(profile.accountId, profile.timeZone))
  if (snapshot.pendingCount !== operations.length) throw new Error('Inconsistent local journal')
  return snapshot
}

// Each encrypted operation is both the durable edit and the pending change.
export async function openPreview(onBlocked: () => void) {
  const db = await openDB<Preview>('habit-local-preview', 2, {
    upgrade(database, version) {
      if (version < 1) {
        database.createObjectStore('profile')
        database.createObjectStore('journal')
      }
      database.createObjectStore('keys')
    },
    blocked: onBlocked,
    blocking: () => db.close(),
  })
  const { key, initial } = await readState(db)
  let committed = initial
  async function save(next: Snapshot) {
    if (next === committed) return
    if (
      !next.lastOperation ||
      next.pendingCount !== committed.pendingCount + 1 ||
      next.accountId !== committed.accountId
    )
      throw new Error('This view is out of date. Reload and try again.')
    // Adding a sequence key instead of overwriting prevents a stale tab
    // from silently discarding changes made in another window.
    try {
      const record = await seal(key, location(next.accountId, next.pendingCount), next.lastOperation)
      await db.add('journal', record, next.pendingCount)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'ConstraintError')
        throw new Error('Habit changed in another window. Reload to catch up.')
      throw new Error('Could not save on this device. Check available storage and try again.', {
        cause: error,
      })
    }
    committed = next
  }
  return { initial, save }
}

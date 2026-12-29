import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import {
  type Installation,
  applyOperation,
  createSnapshot,
  type Operation,
  type Snapshot,
} from '@habit/client'
import { createStorageKey, seal, unseal, type Sealed } from './local-crypto'

type Introduction = 'welcome' | 'hint' | 'done'
type Profile = { accountId: string; timeZone: string; introduction?: Introduction }
interface Preview extends DBSchema {
  profile: { key: string; value: Profile | Sealed }
  journal: { key: number; value: Operation | Sealed }
  replica: { key: string; value: { generation: number; data: Sealed } }
  keys: { key: string; value: CryptoKey }
}

function location(accountId: string, sequence: number) {
  return 'journal/' + accountId + '/' + sequence
}

async function readState(
  db: IDBPDatabase<Preview>,
): Promise<{ key: CryptoKey; profile: Profile; initial: Snapshot; operations: Operation[] }> {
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
    return { key, profile, initial: replay(profile, operations), operations }
  }

  // A missing key must never cause an encrypted store to be reinitialized.
  if ((home && 'format' in home) || (!home && records.length)) throw new Error('Missing local key or profile')
  const profile: Profile = home ?? {
    introduction: 'welcome',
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
  return { key: local, profile, initial, operations }
}

function replay(profile: Profile, operations: Operation[]) {
  const snapshot = operations.reduce(applyOperation, createSnapshot(profile.accountId, profile.timeZone))
  if (snapshot.pendingCount !== operations.length) throw new Error('Inconsistent local journal')
  return snapshot
}

// Each encrypted operation is both the durable edit and the pending change.
export async function openPreview(onBlocked: () => void) {
  const db = await openDB<Preview>('habit-local-preview', 3, {
    upgrade(database, version) {
      if (version < 1) {
        database.createObjectStore('profile')
        database.createObjectStore('journal')
      }
      if (version < 2) database.createObjectStore('keys')
      database.createObjectStore('replica')
    },
    blocked: onBlocked,
    blocking: () => db.close(),
  })

  const { key, profile, initial, operations } = await readState(db)
  const replica = await db.get('replica', 'active')
  let generation = replica?.generation ?? 0
  const state = replica ? await unseal<Installation>(key, 'replica/' + generation, replica.data) : undefined
  const stale = () => new Error('Habit changed in another window. Reload to catch up.')
  async function write(operation?: Operation, next?: Installation) {
    const expected = generation
    const record = next
      ? await seal(key, 'replica/' + (expected + 1), next)
      : await seal(key, location(initial.accountId, operations.length + 1), operation)
    const tx = db.transaction(['journal', 'replica'], 'readwrite')
    const meta = tx.objectStore('replica')
    const journal = tx.objectStore('journal')
    const [current, count] = await Promise.all([meta.get('active'), journal.count()])
    if ((current?.generation ?? 0) !== expected || count !== operations.length || (!next && expected)) {
      await tx.done
      throw stale()
    }
    if (next) {
      await Promise.all([meta.put({ generation: expected + 1, data: record }, 'active'), tx.done])
      generation = expected + 1
    } else if (operation) {
      await Promise.all([journal.add(record, count + 1), tx.done])
      operations.push(operation)
    }
  }
  // Older profiles predate the introduction. Never invite an existing journal
  // or installation to join another account, even if setup was interrupted.
  const introduction = state || operations.length ? 'done' : (profile.introduction ?? 'done')
  async function remember(introduction: Introduction) {
    await db.put('profile', await seal(key, 'profile', { ...profile, introduction }), 'home')
  }
  return { initial, operations, state, write, introduction, remember }
}

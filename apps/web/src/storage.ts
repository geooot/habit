import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import {
  type Installation,
  applyOperation,
  createSnapshot,
  newRecoveryKey,
  type Operation,
  type Snapshot,
} from '@habit/client'
import { createStorageKey, seal, unseal, type Sealed } from './local-crypto'

export type AgentCredential = { secret: string; approved: boolean; expires: number }
type Introduction = 'welcome' | 'hint' | 'done'
type Profile = { accountId: string; timeZone: string; introduction?: Introduction; recoveryKey?: string }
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
): Promise<{ key: CryptoKey; home: Sealed; profile: Profile; initial: Snapshot; operations: Operation[] }> {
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
    return { key, home, profile, initial: replay(profile, operations), operations }
  }

  // A missing key must never cause an encrypted store to be reinitialized.
  if ((home && 'format' in home) || (!home && records.length)) throw new Error('Missing local key or profile')
  const profile: Profile = home ?? {
    recoveryKey: newRecoveryKey(),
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
  return { key: local, home: encryptedHome, profile, initial, operations }
}

function replay(profile: Profile, operations: Operation[]) {
  const snapshot = operations.reduce(applyOperation, createSnapshot(profile.accountId, profile.timeZone))
  if (snapshot.pendingCount !== operations.length) throw new Error('Inconsistent local journal')
  return snapshot
}

// Each encrypted operation is both the durable edit and the pending change.
export async function openPreview(onBlocked: () => void) {
  const db = await openDB<Preview>('habit-local-preview', 4, {
    upgrade(database, version) {
      if (version < 1) {
        database.createObjectStore('profile')
        database.createObjectStore('journal')
      }
      if (version < 2) database.createObjectStore('keys')
      if (version < 3) database.createObjectStore('replica')
    },
    blocked: onBlocked,
    blocking: () => db.close(),
  })

  const { key, home, profile, initial, operations } = await readState(db)
  let stamp = home.iv.join()
  const replica = await db.get('replica', 'active')
  let generation = replica?.generation ?? 0
  const state = replica ? await unseal<Installation>(key, 'replica/' + generation, replica.data) : undefined
  const stale = () => new Error('Habit changed in another window. Reload to catch up.')
  function checkHome(current: Profile | Sealed | undefined) {
    if (!current || !('format' in current) || current.iv.join() !== stamp) throw stale()
  }
  async function write(operation?: Operation, next?: Installation) {
    const expected = generation
    const record = next
      ? await seal(key, 'replica/' + (expected + 1), next)
      : await seal(key, location(initial.accountId, operations.length + 1), operation)
    const tx = db.transaction(['profile', 'journal', 'replica'], 'readwrite')
    checkHome(await tx.objectStore('profile').get('home'))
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
  const recoveryKey = state?.profile.recoveryKey ?? profile.recoveryKey ?? newRecoveryKey()
  async function remember(introduction: Introduction) {
    const record = await seal(key, 'profile', { ...profile, introduction, recoveryKey })
    const tx = db.transaction('profile', 'readwrite')
    checkHome(await tx.store.get('home'))
    await Promise.all([tx.store.put(record, 'home'), tx.done])
    stamp = record.iv.join()
  }
  if (!profile.recoveryKey) await remember(introduction)

  // Only the browser resume credential is durable. Keep it out of backups
  // and clear it with the rest of the installation on reset or replacement.
  const agentRecord = await db.get('profile', 'agent')
  const agentCredential =
    agentRecord && 'format' in agentRecord
      ? await unseal<AgentCredential>(key, 'agent', agentRecord).catch(() => undefined)
      : undefined
  let agentStamp = agentRecord && 'format' in agentRecord ? agentRecord.iv.join() : undefined
  async function rememberAgent(credential?: AgentCredential) {
    const record = credential ? await seal(key, 'agent', credential) : undefined
    const tx = db.transaction('profile', 'readwrite')
    const current = await tx.store.get('agent')
    if ((current && 'format' in current ? current.iv.join() : undefined) !== agentStamp) throw stale()
    if (record) {
      checkHome(await tx.store.get('home'))
      await tx.store.put(record, 'agent')
    } else await tx.store.delete('agent')
    await tx.done
    agentStamp = record?.iv.join()
  }

  // Install the new key and all replacement data in one transaction. An
  // abort (including quota failure) leaves the entire old installation usable.
  const tabs = typeof BroadcastChannel === 'function' ? new BroadcastChannel('habit-installation') : undefined
  // Routes and form fragments belong to the old installation.
  function reopenHome() {
    history.replaceState(null, '', '/')
    window.location.reload()
  }
  if (tabs) tabs.onmessage = reopenHome
  async function replace(next?: Installation) {
    const fresh = await createStorageKey()
    const account: Profile = next
      ? {
          accountId: next.profile.accountId,
          timeZone: next.profile.timeZone!,
          introduction: 'done',
          recoveryKey: next.profile.recoveryKey,
        }
      : {
          accountId: crypto.randomUUID(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          introduction: 'welcome',
          recoveryKey: newRecoveryKey(),
        }
    const header = await seal(fresh, 'profile', account)
    const data = next ? await seal(fresh, 'replica/1', next) : undefined
    const tx = db.transaction(['profile', 'journal', 'keys', 'replica'], 'readwrite')
    const profiles = tx.objectStore('profile')
    const keys = tx.objectStore('keys')
    const journal = tx.objectStore('journal')
    const replica = tx.objectStore('replica')
    const [current, count, latest] = await Promise.all([
      profiles.get('home'),
      journal.count(),
      replica.get('active'),
    ])
    checkHome(current)
    if (count !== operations.length || (latest?.generation ?? 0) !== generation) throw stale()
    await Promise.all([
      profiles.clear(),
      keys.clear(),
      journal.clear(),
      replica.clear(),
      profiles.put(header, 'home'),
      keys.put(fresh, 'local'),
      ...(data ? [replica.put({ generation: 1, data }, 'active')] : []),
      tx.done,
    ])
    db.close()
    tabs?.postMessage('replaced')
    reopenHome()
  }
  return {
    initial,
    operations,
    state,
    write,
    introduction,
    remember,
    replace,
    recoveryKey,
    agentCredential,
    rememberAgent,
  }
}

import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import {
  type Installation,
  type JournalCheckpoint,
  PeerJournal,
  applyOperation,
  createSnapshot,
  newRecoveryKey,
  type Operation,
  initialize,
  peerDelta,
  restorePeer,
} from '@habit/client'
import { createStorageKey, seal, unseal, type Sealed } from './local-crypto'

export type AgentCredential = { secret: string; approved: boolean; expires: number }
type Introduction = 'welcome' | 'hint' | 'done'
type Profile = { accountId: string; timeZone: string; introduction?: Introduction; recoveryKey?: string }
interface Preview extends DBSchema {
  profile: { key: string; value: Profile | Sealed }
  journal: { key: number; value: Operation | Sealed }
  replica: { key: string; value: { generation: number; data: Sealed } }
  updates: { key: number; value: Sealed }
  keys: { key: string; value: CryptoKey }
}

function location(accountId: string, sequence: number) {
  return 'journal/' + accountId + '/' + sequence
}

type Head = Pick<Installation, 'automatic' | 'lastSync' | 'peerSync'> & {
  count: number
  pendingCount: number
  identity: number
}
type Chunk = { update: string; pending: string[] }

function freshHome(): Profile {
  return {
    recoveryKey: newRecoveryKey(),
    introduction: 'welcome',
    accountId: crypto.randomUUID(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}

async function prepare(
  key: CryptoKey,
  state: Installation,
  generation: number,
  previous?: {
    state: Installation
    head: Head
  },
) {
  const { profile, peer, pending, automatic, lastSync, peerSync } = state
  const changed = profile !== previous?.state.profile
  const identity = changed ? generation : previous.head.identity
  const account = profile.accountId
  const update = previous ? peerDelta(previous.state.peer, peer) : peer.update
  // The pending queue grows by appending local IDs. An acknowledgement
  // removes a prefix, so only its length needs to change on disk.
  const added = pending.slice(previous?.state.pending.length ?? 0)
  const count = (previous?.head.count ?? 0) + (update || added.length ? 1 : 0)
  const head: Head = { count, identity, pendingCount: pending.length, automatic, lastSync, peerSync }
  const [data, credentials, chunk] = await Promise.all([
    seal(key, 'head/' + generation, head),
    changed ? seal(key, 'identity/' + identity, profile) : undefined,
    update || added.length
      ? seal(key, 'updates/' + account + '/' + count, { update, pending: added })
      : undefined,
  ])
  return { head, record: { generation, data }, credentials, chunk }
}

const stores = ['profile', 'journal', 'keys', 'replica', 'updates'] as const

type Cache = { journal: JournalCheckpoint; pending: string[] }
function cacheLocation(accountId: string, identity: number, count: number) {
  return 'checkpoint/v1/' + accountId + '/' + identity + '/' + count
}

async function readState(db: IDBPDatabase<Preview>, journal: PeerJournal) {
  const tx = db.transaction(stores, 'readonly')
  const [local, home, identity, active, legacy, total, cache, records, sequence] = await Promise.all([
    tx.objectStore('keys').get('local'),
    tx.objectStore('profile').get('home'),
    tx.objectStore('profile').get('identity'),
    tx.objectStore('replica').get('head'),
    tx.objectStore('replica').get('active'),
    tx.objectStore('updates').count(),
    tx.objectStore('replica').get('checkpoint'),
    tx.objectStore('journal').getAll(),
    tx.objectStore('journal').getAllKeys(),
  ])
  await tx.done
  if (active) {
    if (!local || !home || !('format' in home) || !identity || !('format' in identity))
      throw new Error('Missing local key or identity')
    const { generation, data } = active
    const head = await unseal<Head>(local, 'head/' + generation, data)
    if (total !== head.count) throw new Error('Incomplete local journal')
    const profile = await unseal<Installation['profile']>(local, 'identity/' + head.identity, identity)
    const header = await unseal<Profile>(local, 'profile', home)
    const readFrom = async (offset: number, prefix?: Cache) => {
      // Read only the suffix. Reject a reset or another tab winning a write
      // between decrypting the header and opening this transaction.
      const tail = db.transaction(['updates', 'replica', 'profile'])
      const [latest, current, rows] = await Promise.all([
        tail.objectStore('replica').get('head'),
        tail.objectStore('profile').get('home'),
        tail.objectStore('updates').getAll(IDBKeyRange.lowerBound(offset, true)),
      ])
      await tail.done
      if (
        latest?.generation !== generation ||
        !current ||
        !('format' in current) ||
        current.iv.join() !== home.iv.join()
      )
        throw new Error('Habit changed in another window. Reload to catch up.')
      if (rows.length !== head.count - offset) throw new Error('Incomplete local journal')
      const chunks = await Promise.all(
        rows.map((record, i) =>
          unseal<Chunk>(local, 'updates/' + profile.accountId + '/' + (offset + i + 1), record),
        ),
      )
      const ids = [...(prefix?.pending ?? []), ...chunks.flatMap((chunk) => chunk.pending)]
      if (ids.length < head.pendingCount) throw new Error('Incomplete pending queue')
      const pending = ids.slice(ids.length - head.pendingCount)
      const updates = chunks.map((chunk) => chunk.update)
      const peer = prefix
        ? await journal.resume(profile, prefix.journal, updates)
        : restorePeer(profile.accountId, updates)
      const { automatic, lastSync, peerSync } = head
      const state: Installation = { profile, peer, pending, automatic, lastSync, peerSync }
      return {
        key: local,
        home,
        header,
        state,
        generation,
        head,
        bytes: rows.reduce((sum, row) => sum + row.ciphertext.byteLength, 0),
        checkpointSize: prefix?.journal.size ?? 0,
        refresh: !!cache && !prefix,
      }
    }
    if (
      cache &&
      Number.isSafeInteger(cache.generation) &&
      cache.generation > 0 &&
      cache.generation <= total
    ) {
      try {
        const prefix = await unseal<Cache>(
          local,
          cacheLocation(profile.accountId, head.identity, cache.generation),
          cache.data,
        )
        return await readFrom(cache.generation, prefix)
      } catch {
        // The cache is disposable. A bad authoritative journal still fails
        // the full read below, and never triggers a reset.
      }
    }
    return readFrom(0)
  }

  // v1–4 stored either a standalone journal or a complete paired replica.
  // A paired replica supersedes the pre-pairing journal. Never import both.
  if (
    identity ||
    total ||
    (local && home && !('format' in home)) ||
    (!local && (legacy || (home && 'format' in home))) ||
    (!home && (local || records.length || legacy))
  )
    throw new Error('Missing local key or profile')
  const key = local ?? (await createStorageKey())
  const header = !home ? freshHome() : 'format' in home ? await unseal<Profile>(key, 'profile', home) : home
  header.recoveryKey ??= newRecoveryKey()
  let state: Installation
  if (legacy) {
    state = await unseal<Installation>(key, 'replica/' + legacy.generation, legacy.data)
    header.introduction = 'done'
  } else {
    if (sequence.some((id, i) => id !== i + 1)) throw new Error('Incomplete local journal')
    const ops = await Promise.all(
      records.map(async (record, i) => {
        if ('format' in record) return unseal<Operation>(key, location(header.accountId, i + 1), record)
        if (local) throw new Error('Unexpected unencrypted operation')
        return record
      }),
    )
    const initial = ops.reduce(applyOperation, createSnapshot(header.accountId, header.timeZone))
    if (initial.pendingCount !== ops.length || new Set(ops.map((op) => op.id)).size !== ops.length)
      throw new Error('Inconsistent local journal')
    state = await initialize(header.accountId, header.timeZone, ops, 'This device', header.recoveryKey)
    if (ops.length) header.introduction = 'done'
  }
  const encrypted = await seal(key, 'profile', header)
  const prepared = await prepare(key, state, 1)
  const write = db.transaction(stores, 'readwrite')
  if (await write.objectStore('replica').get('head')) {
    await write.done
    return readState(db, journal)
  }
  await Promise.all([
    write.objectStore('keys').put(key, 'local'),
    write.objectStore('profile').put(encrypted, 'home'),
    write.objectStore('profile').put(prepared.credentials!, 'identity'),
    write.objectStore('replica').put(prepared.record, 'head'),
    ...(prepared.chunk ? [write.objectStore('updates').add(prepared.chunk, 1)] : []),
    write.objectStore('replica').delete('active'),
    write.objectStore('journal').clear(),
    write.done,
  ])
  return {
    key,
    home: encrypted,
    header,
    state,
    generation: 1,
    head: prepared.head,
    checkpointSize: 0,
    bytes: prepared.chunk?.ciphertext.byteLength ?? 0,
    refresh: false,
  }
}

export async function openPreview(onBlocked: () => void) {
  const db = await openDB<Preview>('habit-local-preview', 5, {
    upgrade(database, version) {
      if (version < 1) {
        database.createObjectStore('profile')
        database.createObjectStore('journal')
      }
      if (version < 2) database.createObjectStore('keys')
      if (version < 3) database.createObjectStore('replica')
      if (version < 5) database.createObjectStore('updates')
    },
    blocked: onBlocked,
    blocking: () => db.close(),
  })

  const journal = new PeerJournal()
  const loaded = await readState(db, journal)
  const { key, home, header: profile, state } = loaded
  let { generation, head, bytes, checkpointSize, refresh } = loaded
  let saved = state
  let stamp = home.iv.join()
  const stale = () => new Error('Habit changed in another window. Reload to catch up.')
  function checkHome(current: Profile | Sealed | undefined) {
    if (!current || !('format' in current) || current.iv.join() !== stamp) throw stale()
  }
  let scheduled = false
  function scheduleCheckpoint() {
    const size = journal.size
    if (scheduled || !head.count || !size || (!refresh && size - checkpointSize < 100 && bytes < 1024 * 1024))
      return
    scheduled = true
    const run = async () => {
      const base = saved
      const expected = generation
      const { count, identity } = head
      try {
        const snapshot = journal.checkpoint(base.peer, base.profile)
        if (!snapshot) return
        const data = await seal(key, cacheLocation(base.profile.accountId, identity, count), {
          journal: snapshot,
          pending: base.pending,
        } satisfies Cache)
        const tx = db.transaction(['replica', 'profile'], 'readwrite')
        const meta = tx.objectStore('replica')
        const [current, latest] = await Promise.all([tx.objectStore('profile').get('home'), meta.get('head')])
        checkHome(current)
        if (latest?.generation !== expected) return
        await Promise.all([meta.put({ generation: count, data }, 'checkpoint'), tx.done])
        if (generation === expected) {
          checkpointSize = snapshot.size
          bytes = 0
          refresh = false
        }
      } catch {
        // Quota, tab closure or replacement must not fail a durable edit.
      } finally {
        scheduled = false
        if (generation !== expected) scheduleCheckpoint()
      }
    }
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void run(), { timeout: 2000 })
    else setTimeout(() => void run(), 0)
  }
  async function write(next: Installation) {
    const expected = generation
    const prepared = await prepare(key, next, expected + 1, { state: saved, head })
    const tx = db.transaction(['profile', 'replica', 'updates'], 'readwrite')
    const profiles = tx.objectStore('profile')
    const meta = tx.objectStore('replica')
    const [current, latest] = await Promise.all([profiles.get('home'), meta.get('head')])
    checkHome(current)
    if (latest?.generation !== expected) throw stale()
    await Promise.all([
      meta.put(prepared.record, 'head'),
      ...(prepared.credentials
        ? [profiles.put(prepared.credentials, 'identity'), meta.delete('checkpoint')]
        : []),
      ...(prepared.chunk ? [tx.objectStore('updates').add(prepared.chunk, prepared.head.count)] : []),
      tx.done,
    ])
    bytes += prepared.chunk?.ciphertext.byteLength ?? 0
    if (prepared.credentials) refresh = true
    generation = expected + 1
    head = prepared.head
    saved = next
  }
  const introduction =
    state.peer.accountId || state.profile.members.length > 1 ? 'done' : (profile.introduction ?? 'done')
  const recoveryKey = state.profile.recoveryKey ?? profile.recoveryKey ?? newRecoveryKey()
  async function remember(introduction: Introduction) {
    const record = await seal(key, 'profile', { ...profile, introduction, recoveryKey })
    const tx = db.transaction('profile', 'readwrite')
    checkHome(await tx.store.get('home'))
    await Promise.all([tx.store.put(record, 'home'), tx.done])
    stamp = record.iv.join()
  }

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
      : freshHome()
    const replacement =
      next ?? (await initialize(account.accountId, account.timeZone, [], 'This device', account.recoveryKey))
    const header = await seal(fresh, 'profile', account)
    const prepared = await prepare(fresh, replacement, 1)
    const tx = db.transaction(stores, 'readwrite')
    const profiles = tx.objectStore('profile')
    const keys = tx.objectStore('keys')
    const replica = tx.objectStore('replica')
    const [current, latest] = await Promise.all([profiles.get('home'), replica.get('head')])
    checkHome(current)
    if (latest?.generation !== generation) throw stale()
    await Promise.all([
      ...stores.map((name) => tx.objectStore(name).clear()),
      profiles.put(header, 'home'),
      keys.put(fresh, 'local'),
      profiles.put(prepared.credentials!, 'identity'),
      replica.put(prepared.record, 'head'),
      ...(prepared.chunk ? [tx.objectStore('updates').add(prepared.chunk, 1)] : []),
      tx.done,
    ])
    db.close()
    tabs?.postMessage('replaced')
    reopenHome()
  }
  return {
    state,
    journal,
    scheduleCheckpoint,
    write,
    introduction,
    remember,
    replace,
    recoveryKey,
    agentCredential,
    rememberAgent,
  }
}

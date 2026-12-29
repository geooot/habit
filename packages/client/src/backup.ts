import { protect, unlock } from './sealed.ts'
import { canonical } from './records.ts'
import { applyOperation, createSnapshot, type Operation, type Change } from './index.ts'
import { initialize, type Installation } from './session.ts'
import { projectPeer } from './peer.ts'

type Archive = {
  accountId: string
  timeZone: string
  savedAt: string
  operations: Operation[]
}

export async function verifiedArchive(state: Pick<Installation, 'profile' | 'peer'>, savedAt: string) {
  const { snapshot, operations, unreadable, incomplete } = await projectPeer(state.peer, state.profile)
  if (unreadable || incomplete) throw new Error('Some records could not be verified. Try syncing again.')
  return { accountId: snapshot.accountId, timeZone: snapshot.timeZone, savedAt, operations }
}

export async function exportBackup(key: string, archive: Archive) {
  return protect(key, 'habit-backup-v1', archive)
}

export async function readBackup(key: string, file: string) {
  return prepareRestore(await unlock<Archive>(key, 'habit-backup-v1', file.trim()))
}

// A restore is an independent account. Keep the accepted history (including
// corrections and tombstones), never the old device credentials or grants.
export async function prepareRestore(archive: Archive) {
  const { accountId, timeZone, operations, savedAt } = archive
  if (
    typeof accountId !== 'string' ||
    typeof timeZone !== 'string' ||
    typeof savedAt !== 'string' ||
    !Array.isArray(operations) ||
    !Number.isFinite(Date.parse(savedAt)) ||
    new Set(operations.map((op) => op.id)).size !== operations.length
  )
    throw new Error('Invalid Habit backup.')
  const nextId = crypto.randomUUID()
  function rehome(change: Change): Change {
    if (change.kind === 'metric' || change.kind === 'revision') return change
    if (change.kind === 'log') return { ...change, entry: { ...change.entry, accountId: nextId } }
    const previous = { ...change.previous, accountId: nextId }
    if (change.kind === 'retract') return { ...change, previous }
    return { ...change, previous, entry: { ...change.entry, accountId: nextId } }
  }
  const snapshot = operations.reduce(applyOperation, createSnapshot(accountId, timeZone))
  const restored = operations.map(({ change }) => ({
    id: crypto.randomUUID(),
    change:
      change.kind === 'batch'
        ? { kind: 'batch' as const, changes: change.changes.map(rehome) }
        : rehome(change),
  }))
  const state = await initialize(nextId, timeZone, restored, 'This device')
  const view = await projectPeer(state.peer, state.profile)
  if (
    view.unreadable ||
    view.incomplete ||
    canonical(view.operations) !== canonical(restored) ||
    view.snapshot.entries.length !== snapshot.entries.length ||
    view.snapshot.revisions.length !== snapshot.revisions.length
  )
    throw new Error('Could not verify the restored history.')
  return {
    state: { ...state, pending: [] as string[] },
    savedAt,
    goalCount: new Set(snapshot.revisions.map((r) => r.goalId)).size,
    entryCount: snapshot.entries.length,
  }
}

export type Restore = Awaited<ReturnType<typeof prepareRestore>>

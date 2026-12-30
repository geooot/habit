import {
  applyChange,
  createSnapshot as empty,
  type Change,
  type Snapshot as Data,
  type Task,
} from '@habit/domain'

export type * from './protocol.ts'
export type { Field, Values, Schedule, Weekday, Group, Measure, Test, LocalDate } from '@habit/domain'
export {
  revisionAt,
  windowFor,
  addDays,
  dayView,
  goalProgress,
  isoWeek,
  localDate,
  metricHistory,
} from '@habit/domain'
export { requireCapability, validateDevice } from '@habit/domain'
export type {
  Capability,
  Device,
  Change,
  DayView,
  Entry,
  GoalRevision,
  Item,
  Metric,
  Task,
} from '@habit/domain'

export type Operation = {
  id: string
  requestHash?: string
  change: Change | { kind: 'batch'; changes: Change[] }
}
export type Snapshot = Data & { pendingCount: number; lastOperation?: Operation }

export function createSnapshot(accountId: string, timeZone: string): Snapshot {
  return { ...empty(accountId, timeZone), pendingCount: 0 }
}

export function applyOperation(snapshot: Snapshot, operation: Operation): Snapshot {
  const next =
    operation.change.kind === 'batch'
      ? operation.change.changes.reduce<Data>(applyChange, snapshot)
      : applyChange(snapshot, operation.change)
  if (next === snapshot) return snapshot
  return { ...next, pendingCount: snapshot.pendingCount + 1, lastOperation: operation }
}

export function saveChanges(snapshot: Snapshot, changes: Change[]) {
  if (!changes.length || changes.length > 100) throw new Error('Expected 1 to 100 changes')
  return applyOperation(snapshot, { id: crypto.randomUUID(), change: { kind: 'batch', changes } })
}
export function saveChange(snapshot: Snapshot, change: Change) {
  return applyOperation(snapshot, { id: crypto.randomUUID(), change })
}

export function createCountGoal(
  snapshot: Snapshot,
  input: { title: string; emoji: string; target: number; start: string; weekly: boolean },
) {
  const title = input.title.trim()
  return saveChange(snapshot, {
    kind: 'revision',
    revision: {
      title,
      emoji: input.emoji,
      goalId: crypto.randomUUID(),
      revisionId: crypto.randomUUID(),
      effectiveFrom: input.start,
      state: 'active',
      schedule: input.weekly ? { kind: 'week' } : { kind: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] },
      items: [
        {
          itemId: crypto.randomUUID(),
          label: title,
          mode: 'events',
          fields: [],
          groups: [],
          target: {
            measure: { op: 'entries' },
            test: { op: 'atLeast', value: input.target },
            requireConfirmation: false,
          },
        },
      ],
    },
  })
}

export function logCheck(
  snapshot: Snapshot,
  task: Task,
  date: string,
  metadata: { difficulty?: number; note?: string } = {},
) {
  const { goalId, revisionId, itemId, windowStart } = task
  return saveChange(snapshot, {
    kind: 'log',
    entry: {
      accountId: snapshot.accountId,
      goalId,
      revisionId,
      itemId,
      windowStart,
      activityDate: date,
      recordedAt: new Date().toISOString(),
      entryId: crypto.randomUUID(),
      confirmed: false,
      values: {
        ...(metadata.difficulty !== undefined ? { difficulty: metadata.difficulty } : {}),
        ...(metadata.note ? { note: metadata.note } : {}),
      },
      rows: {},
    },
  })
}

export function undoEntry(snapshot: Snapshot, entryId: string) {
  const previous = snapshot.entries.find((e) => e.entryId === entryId)
  if (!previous) {
    if (snapshot.retractedIds.includes(entryId)) return snapshot
    throw new Error('Unknown entry')
  }
  return saveChange(snapshot, { kind: 'retract', previous })
}
export * from './session.ts'
export {
  admit,
  approve,
  authenticate,
  createOwner,
  enableRecovery,
  enrollment,
  join,
  member,
  pairingCode,
  pairingQR,
  pairingRoom,
  readPairingQR,
  refresh,
  revoke,
  type Access,
  type Enrollment,
  type Review,
  type HostedOwner,
  type HostedReservation,
  sameSigningKey,
} from './pairing.ts'
export { newRecoveryKey, maxBackupBytes } from './sealed.ts'
export { exportBackup, isEncryptedBackup, readBackup, verifiedArchive, type Restore } from './backup.ts'
export { recoveryRoom, serveBackup, recoverBackup } from './recovery.ts'
export * from './transport.ts'
export * from './peer.ts'
export * from './live.ts'
export * from './next-start.ts'

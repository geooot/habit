import { dequal } from 'dequal'
import { revisionAt, validateTimeline } from './calendar.ts'
import { measureItem } from './projection.ts'
import { validateEntry, validateMetric, validateRevision } from './validate.ts'
import type { Change, Entry, GoalRevision, Snapshot } from './types.ts'

// Snapshots share records across edits. Freeze newly copied records so a
// form holding a task or revision cannot mutate saved history in place.
function freezeRecord<T extends object>(record: T): T {
  for (const child of Object.values(record)) {
    if (child !== null && typeof child === 'object') freezeRecord(child)
  }
  return Object.freeze(record)
}

export function createSnapshot(accountId: string, timeZone: string): Snapshot {
  if (!accountId.trim() || !timeZone || /^[+-]/.test(timeZone))
    throw new Error('Account and home zone required')
  new Intl.DateTimeFormat('en', { timeZone })
  return { accountId, timeZone, metrics: [], revisions: [], entries: [], retractedIds: [] }
}

function addRevision(snapshot: Snapshot, revision: GoalRevision): Snapshot {
  const existing = snapshot.revisions.find((r) => r.revisionId === revision.revisionId)
  if (existing) {
    if (dequal(existing, revision)) return snapshot
    throw new Error('A saved revision cannot be edited')
  }
  validateRevision(revision, snapshot.metrics)
  const history = snapshot.revisions.filter((r) => r.goalId === revision.goalId)
  const timeline = [...history, revision]
  validateTimeline(timeline)
  const meanings = new Map<string, string>()
  for (const r of timeline) {
    for (const item of r.items) {
      const fields = [...item.fields, ...item.groups.flatMap((group) => group.fields)]
      for (const field of fields) {
        const key = JSON.stringify([item.itemId, field.fieldId])
        if (meanings.has(key) && meanings.get(key) !== field.metricId)
          throw new Error('Cannot change the metric of an existing field')
        meanings.set(key, field.metricId)
      }
    }
  }
  for (const entry of snapshot.entries) {
    if (
      entry.goalId === revision.goalId &&
      revisionAt(timeline, entry.activityDate)?.revisionId !== entry.revisionId
    ) {
      throw new Error('Revision would displace an existing entry')
    }
  }
  return { ...snapshot, revisions: [...snapshot.revisions, freezeRecord(revision)] }
}

function checkEntry(snapshot: Snapshot, entry: Entry) {
  if (entry.accountId !== snapshot.accountId) throw new Error('Entry belongs to another account')
  const revision = revisionAt(
    snapshot.revisions.filter((r) => r.goalId === entry.goalId),
    entry.activityDate,
  )
  if (!revision || revision.revisionId !== entry.revisionId) throw new Error('Inactive revision')
  validateEntry(entry, revision, snapshot.metrics)
  const item = revision.items.find((i) => i.itemId === entry.itemId)!
  for (const other of snapshot.entries) {
    if (other.entryId === entry.entryId) continue
    if (
      item.mode === 'onePerWindow' &&
      other.goalId === entry.goalId &&
      other.itemId === entry.itemId &&
      other.windowStart === entry.windowStart
    )
      throw new Error('Edit the existing reading for this window')
    if (entry.origin && dequal(entry.origin, other.origin)) throw new Error('Duplicate source observation')
  }
  return item
}

// Local compare-and-set protects corrections and Undo from stale forms.
// Server versions and conflict proposals belong to the replication layer.
export function applyChange(snapshot: Snapshot, change: Change): Snapshot {
  switch (change.kind) {
    case 'metric': {
      const { metric } = change
      const existing = snapshot.metrics.find((m) => m.metricId === metric.metricId)
      if (existing) {
        if (dequal(metric, existing)) return snapshot
        throw new Error('Metric ID already in use')
      }
      validateMetric(metric)
      return { ...snapshot, metrics: [...snapshot.metrics, freezeRecord(structuredClone(metric))] }
    }
    case 'revision':
      return addRevision(snapshot, structuredClone(change.revision))
    case 'log': {
      const { entry } = change
      if (snapshot.retractedIds.includes(entry.entryId)) return snapshot
      const existing = snapshot.entries.find((e) => e.entryId === entry.entryId)
      if (existing) {
        if (dequal(existing, entry)) return snapshot
        throw new Error('Entry ID already in use')
      }
      checkEntry(snapshot, entry)
      return { ...snapshot, entries: [...snapshot.entries, freezeRecord(structuredClone(entry))] }
    }
    case 'retract':
    case 'correct': {
      const { previous } = change
      const current = snapshot.entries.find((e) => e.entryId === previous.entryId)
      if (change.kind === 'retract' && snapshot.retractedIds.includes(previous.entryId)) return snapshot
      if (change.kind === 'correct' && dequal(current, change.entry)) return snapshot
      if (!current || !dequal(current, previous)) throw new Error('Entry has changed since it was opened')
      if (change.kind === 'retract')
        return {
          ...snapshot,
          entries: snapshot.entries.filter((e) => e !== current),
          retractedIds: [...snapshot.retractedIds, current.entryId],
        }
      const entry = structuredClone(change.entry)
      if (
        entry.entryId !== current.entryId ||
        entry.goalId !== current.goalId ||
        entry.itemId !== current.itemId ||
        !dequal(entry.origin, current.origin)
      )
        throw new Error('Cannot change entry identity')
      const item = checkEntry(snapshot, entry)
      if (
        entry.revisionId !== current.revisionId ||
        entry.windowStart !== current.windowStart ||
        measureItem(item, [entry]) !== measureItem(item, [current])
      )
        entry.confirmed = false
      return { ...snapshot, entries: snapshot.entries.map((e) => (e === current ? freezeRecord(entry) : e)) }
    }
    default:
      throw new Error('Unknown change')
  }
}

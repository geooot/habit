import type { Change, Entry } from '@habit/domain'
import { applyOperation, type Operation, type Snapshot } from './index.ts'
import { authorize, changes, type Resolution } from './journal.ts'
import type { Member } from './protocol.ts'

export type ReviewItem = {
  id: string
  operation: Operation
  version: string
  canDismiss: boolean
  canRetry: boolean
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
}

export function record(change: Change) {
  switch (change.kind) {
    case 'metric':
      return 'metric:' + change.metric.metricId
    case 'revision':
      return 'goal:' + change.revision.goalId
    case 'correct':
    case 'log':
      return 'entry:' + change.entry.entryId
    case 'retract':
      return 'entry:' + change.previous.entryId
    default:
      throw new Error('Invalid change')
  }
}

function occupant(snapshot: Snapshot, entry: Entry) {
  const item = snapshot.revisions
    .find((r) => r.revisionId === entry.revisionId)
    ?.items.find((i) => i.itemId === entry.itemId)
  if (item?.mode !== 'onePerWindow') return
  return snapshot.entries.find(
    (e) => e.goalId === entry.goalId && e.itemId === entry.itemId && e.windowStart === entry.windowStart,
  )
}

function rebase(snapshot: Snapshot, change: Change): Change {
  if (change.kind === 'log') {
    const previous = occupant(snapshot, change.entry)
    if (!previous) return change
    // Keep the existing identity. Never turn a manual reading into an import
    // or move an external observation onto a different source.
    if (canonical(previous.origin) !== canonical(change.entry.origin)) throw new Error('Source mismatch')
    return {
      kind: 'correct',
      previous,
      entry: { ...change.entry, entryId: previous.entryId, confirmed: false },
    }
  }
  if (change.kind !== 'correct' && change.kind !== 'retract') return change
  const previous = snapshot.entries.find((e) => e.entryId === change.previous.entryId)
  if (!previous) throw new Error('Cannot restore a retracted entry')
  return { ...change, previous }
}

// Version the records displayed for this decision, including a singleton
// window's competing entry and the goal timeline that makes a reading valid.
function versionOf(snapshot: Snapshot, versions: Map<string, string>, candidates: Operation[]) {
  const keys = new Set<string>()
  for (const candidate of candidates) {
    for (const change of changes(candidate)) {
      keys.add(record(change))
      if (change.kind === 'correct' || change.kind === 'log' || change.kind === 'retract') {
        const entry = change.kind === 'retract' ? change.previous : change.entry
        keys.add('goal:' + entry.goalId)
        const current = occupant(snapshot, entry)
        if (current) keys.add('entry:' + current.entryId)
      }
    }
  }
  return JSON.stringify([candidates.length, ...[...keys].sort().map((k) => [k, versions.get(k)])])
}

export function reviewItem(
  snapshot: Snapshot,
  versions: Map<string, string>,
  candidates: Operation[],
  actor: Member,
  blocked: boolean,
) {
  const [operation] = candidates
  const item: ReviewItem = { id: operation.id, operation, version: '', canDismiss: false, canRetry: false }
  let retry: Operation['change'] | undefined
  try {
    if (blocked) return { item }
    item.version = versionOf(snapshot, versions, candidates)
    for (const candidate of candidates) authorize(actor, snapshot.accountId, candidate)
    if (actor.device.capabilities.includes('import')) return { item }
    item.canDismiss = true
    if (candidates.length === 1) {
      const change =
        operation.change.kind === 'batch'
          ? { kind: 'batch' as const, changes: operation.change.changes.map((c) => rebase(snapshot, c)) }
          : rebase(snapshot, operation.change)
      const target = { ...operation, change }
      authorize(actor, snapshot.accountId, target)
      if (applyOperation(snapshot, target) !== snapshot) {
        item.canRetry = true
        retry = change
      }
    }
  } catch {
    // A failed preview can still be dismissed. A deleted entry, invalid
    // schedule or duplicate ID needs a separate manual edit to be reassigned.
  }
  return { item, retry }
}

export function decision(review: ReturnType<typeof reviewItem>, resolution: Resolution): Operation['change'] {
  const { item, retry } = review
  if (resolution.id !== item.id || resolution.version !== item.version)
    throw new Error('Review changed since it was opened')
  if (!item.canDismiss) throw new Error('Review unavailable or insufficient access')
  if (resolution.action === 'keep') return item.operation.change
  if (resolution.action === 'retry' && retry) return retry
  throw new Error('Cannot retry this proposal')
}

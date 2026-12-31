import { validateEntry, type Metric, type Entry, type Change } from '@habit/domain'
import { changes, type Authored } from './journal.ts'
import { record } from './records.ts'

function ordinal(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

// Only a signed author can win an owner tie. Use ordinal comparison on every
// platform, including the last fallback for two edits by the same device.
function compare(a: Authored, b: Authored, owner?: string) {
  return (
    (b.editedAt ?? 0) - (a.editedAt ?? 0) ||
    Number(b.author === owner) - Number(a.author === owner) ||
    ordinal(a.author, b.author) ||
    ordinal(a.operation.id, b.operation.id)
  )
}

function causal(
  events: Authored[],
  order: (a: Authored, b: Authored) => number,
  preferred = new Map<Authored, Authored[]>(),
) {
  const children = new Map<string, Authored[]>()
  const remaining = new Map<Authored, number>()
  const ready: Authored[] = []
  for (const event of events) {
    remaining.set(event, event.parents.length)
    if (!event.parents.length) ready.push(event)
    for (const parent of event.parents) {
      const list = children.get(parent) ?? []
      list.push(event)
      children.set(parent, list)
    }
  }
  const ordered: Authored[] = []
  while (ready.length) {
    ready.sort(order)
    // A preferred edit may still be waiting for unrelated offline work.
    // A cycle of preferences across atomic batches cannot override causality.
    const index = ready.findIndex((event) => !preferred.get(event)?.some((other) => remaining.has(other)))
    const [event] = ready.splice(Math.max(index, 0), 1)
    remaining.delete(event)
    ordered.push(event)
    for (const child of children.get(event.operation.id) ?? []) {
      const left = remaining.get(child)! - 1
      remaining.set(child, left)
      if (!left) ready.push(child)
    }
  }
  return ordered
}

// Only compare edits and check-ins from independent branches. An edit can
// retain the revision ID when the original check-in is still valid. Otherwise
// play all concurrent readings first so the dated fallback covers them all.
function orderGoalEdits(ordered: Authored[], preferred: Map<Authored, Authored[]>) {
  // A linear journal has no offline branches to reconcile.
  if (ordered.every((event, i) => !i || event.parents.includes(ordered[i - 1].operation.id))) return
  const edits: [Authored, Extract<Change, { kind: 'edit' | 'cancel' }>][] = []
  const readings = new Map<string, [Authored, Entry][]>()
  const metrics: Metric[] = []
  for (const event of ordered) {
    for (const change of changes(event.operation)) {
      if ((change.kind === 'edit' && change.replace) || change.kind === 'cancel') edits.push([event, change])
      if (change.kind === 'metric') metrics.push(change.metric)
      if (change.kind === 'log' || change.kind === 'correct') {
        const list = readings.get(change.entry.revisionId) ?? []
        list.push([event, change.entry])
        readings.set(change.entry.revisionId, list)
      }
    }
  }
  if (!edits.length) return
  const byId = new Map(ordered.map((event) => [event.operation.id, event]))
  function ancestors(event: Authored) {
    const ids = new Set(event.parents)
    for (const id of ids) for (const parent of byId.get(id)!.parents) ids.add(parent)
    return ids
  }
  function prefer(first: Authored, second: Authored) {
    const list = preferred.get(second) ?? []
    list.push(first)
    preferred.set(second, list)
  }
  for (const [edit, change] of edits) {
    const logs = readings.get(change.kind === 'edit' ? change.previousId : change.revisionId)
    if (!logs?.length) continue
    const before = ancestors(edit)
    const after = new Set([edit.operation.id])
    for (const event of ordered) {
      if (event.parents.some((id) => after.has(id))) after.add(event.operation.id)
    }
    const concurrent = logs.filter(([log]) => !before.has(log.operation.id) && !after.has(log.operation.id))
    const occupants = new Map<string, string>()
    const protect = concurrent.some(([log, entry]) => {
      if (change.kind === 'cancel' || (log.editedAt ?? 0) <= (edit.editedAt ?? 0)) return true
      try {
        validateEntry(entry, { ...change.revision, revisionId: change.previousId }, metrics)
        const item = change.revision.items.find((i) => i.itemId === entry.itemId)
        if (item?.mode === 'onePerWindow') {
          const key = JSON.stringify([entry.itemId, entry.windowStart])
          if (occupants.has(key) && occupants.get(key) !== entry.entryId) return true
          occupants.set(key, entry.entryId)
        }
        return false
      } catch {
        return true
      }
    })
    for (const [log] of concurrent) {
      if (protect) prefer(log, edit)
      else prefer(edit, log)
    }
  }
}

export function replayOrder(events: Authored[], owner?: string) {
  // Exclude missing parents and cycles before comparing edits.
  const legacy = new Set(events.flatMap((event) => (event.resolution ? [event.resolution.id] : [])))
  const order = (a: Authored, b: Authored) =>
    legacy.size && a.editedAt === undefined && b.editedAt === undefined
      ? ordinal(a.operation.id, b.operation.id)
      : compare(a, b, owner)
  const ordered = causal(events, order)
  const singleton = new Set<string>()
  for (const { operation } of ordered) {
    for (const change of changes(operation)) {
      if ((change.kind !== 'revision' && change.kind !== 'edit') || !Array.isArray(change.revision.items))
        continue
      for (const item of change.revision.items) {
        if (item?.mode === 'onePerWindow')
          singleton.add(JSON.stringify([change.revision.revisionId, item.itemId]))
      }
    }
  }

  // Rank each branch by its newest edit to this record. An unrelated later
  // check-in must never promote an older correction on the same device.
  const ranks = new Map<string, Authored>()
  const forks = new Map<string, Map<Authored, Authored>>()
  function compete(key: string, event: Authored, rank: Authored) {
    const group = forks.get(key) ?? new Map()
    group.set(event, rank)
    forks.set(key, group)
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const event = ordered[i]
    changes(event.operation).forEach((change, index) => {
      const key = record(change)
      const prior = event.before[index]
      const branch = JSON.stringify([key, prior])
      const next = ranks.get(JSON.stringify([key, event.operation.id]))
      const rank = next && compare(next, event, owner) < 0 ? next : event
      compete(branch, event, rank)
      const best = ranks.get(branch)
      if (prior && (!best || compare(rank, best, owner) < 0)) ranks.set(branch, rank)
      if (change.kind === 'log' || change.kind === 'correct') {
        const entry = change.entry
        if (change.kind === 'log' && entry.origin)
          compete(JSON.stringify(['source', entry.origin.sourceId, entry.origin.externalKey]), event, rank)
        if (
          singleton.has(JSON.stringify([entry.revisionId, entry.itemId])) &&
          (change.kind === 'log' || change.previous?.windowStart !== entry.windowStart)
        ) {
          compete(JSON.stringify(['window', entry.goalId, entry.itemId, entry.windowStart]), event, rank)
        }
      }
    })
  }

  const preferred = new Map<Authored, Authored[]>()
  for (const group of forks.values()) {
    if (group.size < 2) continue
    // Preserve the original replay order for historical manual decisions.
    if (
      legacy.size &&
      [...group.keys()].some((event) => legacy.has(event.operation.id)) &&
      [...group.values()].every((event) => event.editedAt === undefined)
    )
      continue
    const ranked = [...group].sort((a, b) => compare(a[1], b[1], owner))
    for (let i = 1; i < ranked.length; i++) {
      const [event] = ranked[i]
      const list = preferred.get(event) ?? []
      list.push(ranked[i - 1][0])
      preferred.set(event, list)
    }
  }
  orderGoalEdits(ordered, preferred)
  return preferred.size ? causal(ordered, order, preferred) : ordered
}

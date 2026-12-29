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
      if (change.kind !== 'revision' || !Array.isArray(change.revision.items)) continue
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
  return preferred.size ? causal(ordered, order, preferred) : ordered
}

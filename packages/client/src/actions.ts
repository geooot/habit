import {
  PeerJournal,
  applyOperation,
  createSnapshot,
  saveChange,
  dayView,
  localDate,
  type GoalRevision,
  member,
  requireCapability,
  revisionAt,
  type Installation,
  type Persist,
  type Snapshot,
  type Device,
  type Operation,
} from './index.ts'

import { ActionError, buildGoal } from './agent-goals.ts'
import { canonical } from './records.ts'
import type { CreateGoal, UpdateGoal, Log } from './tools.ts'
export { ActionError }

// Compare the normalized request before applying defaults, generating IDs or
// looking up the latest revision. Keep the fingerprint with the durable edit.
async function fingerprint(input: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(input)))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

function reused(): never {
  throw new ActionError('key_reused', 'Key already used with different input.')
}

export async function actions(
  state: Installation,
  persist: Persist,
  requestedDate?: string,
  journal = new PeerJournal(),
) {
  if (!state.profile.secret) throw new Error('This device can sync encrypted records only.')
  const device = member(state.profile).device
  requireCapability(device, state.profile.accountId, 'decrypt')
  const { snapshot, operations, unreadable } = await journal.project(state.peer, state.profile)
  return snapshotActions(
    { snapshot, operations, device, pending: state.pending, lastSync: state.lastSync, unreadable, save },
    requestedDate,
  )

  async function save(next: Snapshot, id: string) {
    const peer = await journal.add(state.peer, state.profile, [{ ...next.lastOperation!, id }])
    await persist({ ...state, peer, pending: [...state.pending, id] })
  }
}

type LocalStore = {
  snapshot: Snapshot
  operations: Operation[]
  device?: Device
  pending: string[]
  lastSync?: string
  unreadable: number
  save: (next: Snapshot, id: string) => Promise<void>
}

export function snapshotActions(
  { snapshot, operations, device, pending, lastSync, unreadable, save }: LocalStore,
  requestedDate?: string,
) {
  const prefix = device?.deviceId ?? 'browser-agent'
  const today = localDate(new Date().toISOString(), snapshot.timeZone)
  const date = requestedDate ?? today
  const status = {
    date,
    timeZone: snapshot.timeZone,
    pending: pending.length,
    lastSync,
    unreadable,
  }

  function latest(data: Snapshot, goalId: string) {
    return data.revisions
      .filter((r) => r.goalId === goalId)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
  }
  async function writeGoal(input: CreateGoal | UpdateGoal) {
    if (device) requireCapability(device, snapshot.accountId, 'goals')
    const id = prefix + '/' + input.key
    const existing = operations.find((o) => o.id === id)
    const hash = await fingerprint(input)
    let revision: GoalRevision
    if (existing) {
      if (existing.requestHash && existing.requestHash !== hash) return reused()
      const change = existing.change.kind === 'batch' ? existing.change.changes.at(-1) : existing.change
      if (change?.kind === 'revision') revision = change.revision
      else if (
        existing.requestHash &&
        'goalId' in input &&
        (change?.kind === 'edit' || change?.kind === 'appearance' || change?.kind === 'cancel')
      ) {
        // A retry must return the original IDs and date even after another
        // in-place edit or cancellation. Replay only on this retry path.
        const original = operations
          .slice(0, operations.indexOf(existing) + 1)
          .reduce(applyOperation, createSnapshot(snapshot.accountId, snapshot.timeZone))
        revision = latest(original, input.goalId)
      } else return reused()
      if (!existing.requestHash) {
        // Older check-in goals have no request fingerprint.
        const test = revision.items[0].target.test
        if (
          existing.change.kind !== 'revision' ||
          'goalId' in input ||
          input.fields ||
          input.items ||
          input.progress ||
          input.preferredTime ||
          input.weekdays ||
          input.everyDays ||
          (input.repeat !== 'weekly' && input.repeat !== 'daily') ||
          revision.title !== input.title ||
          revision.emoji !== (input.emoji ?? '🎯') ||
          (revision.schedule.kind === 'week') !== (input.repeat === 'weekly') ||
          test.op !== 'atLeast' ||
          test.value !== (input.target ?? 1) ||
          (input.date && input.date !== revision.effectiveFrom)
        )
          return reused()
      }
    } else {
      const next = buildGoal(snapshot, input, today)
      revision = 'goalId' in input ? latest(next, input.goalId) : next.revisions.at(-1)!
      await save({ ...next, lastOperation: { ...next.lastOperation!, requestHash: hash } }, id)
    }
    return {
      id,
      goalId: revision.goalId,
      revisionId: revision.revisionId,
      effectiveFrom: revision.effectiveFrom,
      itemId: revision.items[0].itemId,
      itemIds: revision.items.map((i) => i.itemId),
      pending: !existing || pending.includes(id),
    }
  }
  return {
    due() {
      return { ...dayView(snapshot, date), ...status }
    },
    goals() {
      const groups = Map.groupBy(snapshot.revisions, (r) => r.goalId)
      const goals = Array.from(groups.values(), (rs) => revisionAt(rs, date)).filter(
        (r): r is GoalRevision => r?.state === 'active',
      )
      const upcoming = snapshot.revisions.filter((r) => r.effectiveFrom > date)
      const ids = new Set(
        [...goals, ...upcoming].flatMap((r) =>
          r.items.flatMap((i) => [...i.fields, ...i.groups.flatMap((g) => g.fields)].map((f) => f.metricId)),
        ),
      )
      return { goals, upcoming, metrics: snapshot.metrics.filter((m) => ids.has(m.metricId)), ...status }
    },
    create: (input: CreateGoal) => writeGoal(input),
    update: (input: UpdateGoal) => writeGoal(input),
    async log(input: Log) {
      if (device) requireCapability(device, snapshot.accountId, 'entries')
      const id = prefix + '/' + input.key
      const existing = operations.find((o) => o.id === id)
      const hash = await fingerprint(input)
      if (existing) {
        if (existing.change.kind !== 'log') return reused()
        const entry = existing.change.entry
        if (
          existing.requestHash
            ? existing.requestHash !== hash
            : input.values ||
              input.rows ||
              input.confirmed ||
              entry.itemId !== input.itemId ||
              (input.date && entry.activityDate !== date)
        )
          return reused()
        return { id, entryId: entry.entryId, pending: pending.includes(id) }
      }
      const view = dayView(snapshot, date)
      const task = [...view.daily, ...view.weekly].find((t) => t.itemId === input.itemId)
      if (!task) throw new ActionError('item_not_due', 'Unknown or unscheduled item.')
      const { goalId, revisionId, itemId, windowStart } = task
      const item = snapshot.revisions
        .find((r) => r.revisionId === revisionId)!
        .items.find((i) => i.itemId === itemId)!
      if (item.mode === 'onePerWindow' && task.entries.length) throw new ActionError('reading_exists')
      if (
        !input.values &&
        !input.rows &&
        (item.mode === 'onePerWindow' || item.groups.length || item.fields.some((f) => f.required))
      )
        throw new ActionError('form_required', 'Use the Habit app to fill in this entry.')
      const rows = Object.fromEntries(
        Object.entries(input.rows ?? {}).map(([groupId, list]) => [
          groupId,
          list.map((values) => ({ rowId: crypto.randomUUID(), values })),
        ]),
      )
      const entryId = crypto.randomUUID()
      let next: Snapshot
      try {
        next = saveChange(snapshot, {
          kind: 'log',
          entry: {
            accountId: snapshot.accountId,
            goalId,
            revisionId,
            itemId,
            windowStart,
            entryId,
            activityDate: date,
            recordedAt: new Date().toISOString(),
            values: input.values ?? {},
            rows,
            confirmed: input.confirmed ?? false,
          },
        })
      } catch {
        throw new ActionError('invalid_entry')
      }
      await save({ ...next, lastOperation: { ...next.lastOperation!, requestHash: hash } }, id)
      return { id, entryId, pending: true }
    },
  }
}

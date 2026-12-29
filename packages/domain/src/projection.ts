import { Decimal } from 'decimal.js'
import { assertDate, revisionAt, windowFor } from './calendar.ts'
import type { DayView, Entry, Item, LocalDate, Snapshot, Task, Test, Values } from './types.ts'

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function chronological(a: Entry, b: Entry) {
  return (
    compare(a.activityDate, b.activityDate) ||
    Date.parse(a.occurredAt ?? a.recordedAt) - Date.parse(b.occurredAt ?? b.recordedAt) ||
    compare(a.entryId, b.entryId)
  )
}

export type Sample = {
  entryId: string
  activityDate: LocalDate
  rowId?: string
  value: Values[string]
}

// Both charts and targets consume the same ordered observations.
function fieldSamples(item: Item, entries: Entry[], fieldId: string): Sample[] {
  const group = item.groups.find((g) => g.fields.some((f) => f.fieldId === fieldId))
  return entries.flatMap(({ entryId, activityDate, values, rows }) => {
    if (!group)
      return Object.hasOwn(values, fieldId) ? [{ entryId, activityDate, value: values[fieldId] }] : []
    return (Object.hasOwn(rows, group.groupId) ? rows[group.groupId] : [])
      .filter((row) => Object.hasOwn(row.values, fieldId))
      .map((row) => ({ entryId, activityDate, rowId: row.rowId, value: row.values[fieldId] }))
  })
}

export function metricHistory(
  snapshot: Snapshot,
  goalId: string,
  itemId: string,
  metricId: string,
): Sample[] {
  const revisions = new Map(
    snapshot.revisions.filter((r) => r.goalId === goalId).map((r) => [r.revisionId, r]),
  )
  return snapshot.entries
    .filter((e) => e.goalId === goalId && e.itemId === itemId)
    .sort(chronological)
    .flatMap((entry) => {
      const item = revisions.get(entry.revisionId)!.items.find((i) => i.itemId === itemId)!
      return [...item.fields, ...item.groups.flatMap((g) => g.fields)]
        .filter((field) => field.metricId === metricId)
        .flatMap((field) => fieldSamples(item, [entry], field.fieldId))
    })
}

export function measureItem(item: Item, entries: Entry[]): Task['actual'] {
  const measure = item.target.measure
  if (measure.op === 'entries') return entries.length
  if (measure.op === 'rows')
    return entries.reduce(
      (sum, e) => sum + (Object.hasOwn(e.rows, measure.groupId) ? e.rows[measure.groupId].length : 0),
      0,
    )
  const samples = fieldSamples(item, entries, measure.fieldId)
  if (measure.op === 'present') return samples.length > 0
  if (!samples.length) return null
  if (measure.op === 'latest') return samples.at(-1)!.value
  // Revision validation restricts arithmetic to numeric fields.
  const numbers = samples.map((s) => s.value as number)
  switch (measure.op) {
    case 'min':
      return numbers.reduce((a, b) => Math.min(a, b))
    case 'max':
      return numbers.reduce((a, b) => Math.max(a, b))
    case 'mean':
    case 'sum': {
      const sum = numbers.reduce((total, value) => total.plus(value), new Decimal(0))
      return (measure.op === 'mean' ? sum.dividedBy(numbers.length) : sum).toNumber()
    }
  }
}

function passes(test: Test, actual: Task['actual']) {
  if (test.op === 'equals') return actual === test.value
  if (typeof actual !== 'number') return false
  if (test.op === 'between') return actual >= test.low && actual <= test.high
  return test.op === 'atLeast' ? actual >= test.value : actual <= test.value
}

function evaluate(item: Item, entries: Entry[]) {
  const { test, measure, requireConfirmation } = item.target
  const actual = measureItem(item, entries)
  const confirmed = entries.some((entry) => entry.confirmed)
  let score = 0
  if (!requireConfirmation || confirmed) {
    if (passes(test, actual)) score = 1
    else if (
      !confirmed &&
      test.op === 'atLeast' &&
      test.value > 0 &&
      typeof actual === 'number' &&
      actual >= 0 &&
      (measure.op === 'entries' || measure.op === 'rows' || measure.op === 'sum')
    )
      score = actual / test.value
  }
  return {
    actual,
    score,
    settled: score === 1 || confirmed,
    target: 'value' in test && typeof test.value === 'number' ? test.value : null,
  }
}

function average(values: number[]) {
  return values.reduce((total, x) => total + x, 0) / values.length
}

export function goalProgress(tasks: readonly Task[]) {
  const byGoal = Map.groupBy(tasks, (task) => task.goalId)
  return [...byGoal.keys()].sort().map((goalId) => {
    const items = byGoal.get(goalId)!
    return { goalId, title: items[0].title, score: average(items.map((item) => item.score)) }
  })
}

function ring(tasks: Task[]) {
  return tasks.length ? average(goalProgress(tasks).map((goal) => goal.score)) : null
}

export function dayView(snapshot: Snapshot, date: LocalDate): DayView {
  assertDate(date)
  const daily: Task[] = [],
    weekly: Task[] = []
  const byGoal = Map.groupBy(snapshot.revisions, (r) => r.goalId)
  const logs = Map.groupBy(snapshot.entries, (e) => e.revisionId)
  for (const goalId of [...byGoal.keys()].sort()) {
    const revision = revisionAt(byGoal.get(goalId)!, date)
    if (!revision) continue
    const window = windowFor(revision, date)
    if (!window) continue
    const { title, emoji = '🎯', revisionId } = revision
    const tasks = revision.schedule.kind === 'week' ? weekly : daily
    const inWindow = (logs.get(revisionId) ?? []).filter((entry) => entry.windowStart === window.start)
    for (const item of revision.items) {
      const { itemId, label } = item
      const entries = inWindow.filter((e) => e.itemId === itemId).sort(chronological)
      tasks.push({
        goalId,
        revisionId,
        itemId,
        title,
        label,
        emoji,
        windowStart: window.start,
        entries,
        ...evaluate(item, entries),
      })
    }
  }
  for (const tasks of [daily, weekly]) tasks.sort((a, b) => Number(a.settled) - Number(b.settled))
  return { daily, weekly, dailyScore: ring(daily), weeklyScore: ring(weekly) }
}

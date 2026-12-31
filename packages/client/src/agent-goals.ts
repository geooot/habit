import {
  isoWeek,
  goalEdit,
  appearanceChanges,
  saveChanges,
  type Change,
  type Field,
  type GoalRevision,
  type Item,
  type Metric,
  type Schedule,
  type Snapshot,
  type Weekday,
} from './index.ts'
import type { CreateGoal, UpdateGoal } from './tools.ts'
import { canonical } from './records.ts'

export class ActionError extends Error {
  readonly code: string
  constructor(code: string, message: string = code) {
    super(message)
    this.code = code
  }
}

type Input = CreateGoal | UpdateGoal

function scheduleFor(input: Input, start: string, previous?: Schedule): Schedule {
  const repeat = input.repeat ?? (input.weekdays ? 'weekdays' : input.everyDays ? 'interval' : undefined)
  if ((input.weekdays && repeat !== 'weekdays') || (input.everyDays && repeat !== 'interval'))
    throw new ActionError('conflicting_schedule')
  switch (repeat) {
    case 'daily':
      return { kind: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] }
    case 'weekly':
      return { kind: 'week' }
    case 'weekdays': {
      const weekdays = input.weekdays ?? (previous?.kind === 'days' ? previous.weekdays : undefined)
      if (!weekdays || new Set(weekdays).size !== weekdays.length) throw new ActionError('invalid_weekdays')
      return { kind: 'days', weekdays: weekdays as Weekday[] }
    }
    case 'interval': {
      const everyDays = input.everyDays ?? (previous?.kind === 'interval' ? previous.everyDays : undefined)
      if (!everyDays) throw new ActionError('missing_interval')
      if (previous?.kind === 'interval' && previous.everyDays === everyDays) return previous
      return { kind: 'interval', everyDays, anchor: start }
    }
    default:
      return previous!
  }
}

function allFields(item: Item) {
  return [...item.fields, ...item.groups.flatMap((group) => group.fields)]
}

// Like the web form, all items share one field layout and progress rule.
// Reuse identities for unchanged measurements so charts span revisions.
function buildFields(
  input: NonNullable<Input['fields']>,
  snapshot: Snapshot,
  changes: Change[],
  previous?: Item,
) {
  const original = previous ? allFields(previous) : []
  const names = new Set<string>()
  const fields: Field[] = [],
    rows: Field[] = []
  for (const { label, valueType, unit, choices, repeated, required, min, max, step } of input) {
    if (names.has(label)) throw new ActionError('duplicate_field')
    names.add(label)
    const old = original.find((f) => f.label === label)
    const prior = snapshot.metrics.find((m) => m.metricId === old?.metricId)
    const reuse =
      prior &&
      prior.valueType === valueType &&
      prior.unit === unit &&
      canonical(prior.choices?.map((c) => c.label)) === canonical(choices)
    if (choices && new Set(choices).size !== choices.length) throw new ActionError('duplicate_choice')
    const metric: Metric = reuse
      ? prior
      : {
          label,
          valueType,
          metricId: crypto.randomUUID(),
          ...(unit ? { unit } : {}),
          ...(choices ? { choices: choices.map((label) => ({ label, id: crypto.randomUUID() })) } : {}),
        }
    if (!reuse) changes.push({ kind: 'metric', metric })
    const field: Field = {
      label,
      metricId: metric.metricId,
      fieldId: reuse ? old!.fieldId : crypto.randomUUID(),
      required: required ?? (repeated || (reuse && old?.required) || false),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}),
    }
    if (repeated) rows.push(field)
    else fields.push(field)
  }
  return { fields, rows }
}

function configure(item: Item, input: Input): Item {
  const { progress, target } = input
  if (!progress) {
    const measure = item.target.measure
    if ('fieldId' in measure) {
      const selected = allFields(item).find((f) => f.fieldId === measure.fieldId)
      if (!selected) throw new ActionError('progress_field_removed')
      if (input.fields && !selected.required) throw new ActionError('progress_field_must_be_required')
    }
    if (target === undefined) return item
    const test = item.target.test
    if (test.op !== 'atLeast' && test.op !== 'atMost') throw new ActionError('incompatible_target')
    if (test.op === 'atLeast' && target <= 0) throw new ActionError('invalid_target')
    return { ...item, target: { ...item.target, test: { ...test, value: target } } }
  }
  if (progress.rule === 'entries')
    return {
      ...item,
      mode: 'events',
      target: {
        measure: { op: 'entries' },
        test: { op: 'atLeast', value: target ?? 1 },
        requireConfirmation: false,
      },
    }
  const field = allFields(item).find((f) => f.label === progress.field)
  if (!field) throw new ActionError('unknown_progress_field')
  const requireField = (f: Field) => (f === field ? { ...f, required: true } : f)
  const record = progress.rule === 'record'
  const limit = progress.rule === 'limit'
  if (record && target !== undefined) throw new ActionError('incompatible_target')
  if (!record && (target === undefined || (!limit && target <= 0))) throw new ActionError('invalid_target')
  return {
    ...item,
    fields: item.fields.map(requireField),
    groups: item.groups.map((g) => ({ ...g, fields: g.fields.map(requireField) })),
    mode: limit || record ? 'onePerWindow' : 'events',
    target: record
      ? {
          measure: { op: 'present', fieldId: field.fieldId },
          test: { op: 'equals', value: true },
          requireConfirmation: false,
        }
      : {
          measure: { op: 'sum', fieldId: field.fieldId },
          test: { op: limit ? 'atMost' : 'atLeast', value: target! },
          requireConfirmation: limit,
        },
  }
}

export function buildGoal(snapshot: Snapshot, input: Input, today: string) {
  let previous: GoalRevision | undefined
  if ('goalId' in input) {
    previous = snapshot.revisions
      .filter((r) => r.goalId === input.goalId)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
    if (!previous) throw new ActionError('unknown_goal')
    if (input.cancelUpcoming) {
      if (
        Object.keys(input).some((k) => !['goalId', 'key', 'cancelUpcoming'].includes(k)) ||
        !goalEdit(snapshot, today, previous, false).canCancel
      )
        throw new ActionError('invalid_cancellation')
      return saveChanges(snapshot, [
        { kind: 'cancel', goalId: input.goalId, revisionId: previous.revisionId, today },
      ])
    }
    const keys = Object.keys(input).filter((k) => !['goalId', 'key'].includes(k))
    if (!keys.length) throw new ActionError('empty_update')
    if (keys.every((k) => ['title', 'emoji', 'preferredTime'].includes(k))) {
      const appearance = appearanceChanges(previous, input)
      if (!appearance.length) throw new ActionError('empty_update')
      try {
        return saveChanges(snapshot, appearance)
      } catch {
        throw new ActionError('invalid_goal')
      }
    }
    if (previous.state !== 'active') throw new ActionError('unknown_goal')
  }
  const weekly =
    input.repeat === 'weekly' ||
    (!input.repeat && !input.weekdays && !input.everyDays && previous?.schedule.kind === 'week')
  const plan = previous && goalEdit(snapshot, today, previous, weekly)
  const start = input.date ?? plan?.start ?? today
  if (plan && ((plan.minimum && start < plan.minimum) || (plan.monday && isoWeek(start).start !== start)))
    throw new ActionError('invalid_effective_date')
  let schedule = scheduleFor(input, start, previous?.schedule)
  if (schedule.kind === 'interval' && plan?.replace && start !== previous?.effectiveFrom)
    schedule = { ...schedule, anchor: start }
  const title = input.title ?? previous!.title
  const changes: Change[] = []
  const layout = input.fields && buildFields(input.fields, snapshot, changes, previous?.items[0])
  const labels = input.items ?? previous?.items.map((item) => item.label) ?? [title]
  if (new Set(labels).size !== labels.length) throw new ActionError('duplicate_item')
  const items = labels.map((label) => {
    const old = previous?.items.find((i) => i.label === label)
    const base = old ?? previous?.items[0]
    const item: Item = base
      ? { ...base, itemId: old?.itemId ?? crypto.randomUUID(), label }
      : {
          label,
          itemId: crypto.randomUUID(),
          fields: [],
          groups: [],
          mode: 'events',
          target: {
            measure: { op: 'entries' },
            test: { op: 'atLeast', value: 1 },
            requireConfirmation: false,
          },
        }
    if (!input.items && previous?.items.length === 1 && label === previous.title) item.label = title
    if (layout) {
      item.fields = layout.fields
      item.groups = layout.rows.length
        ? [
            {
              groupId: old?.groups[0]?.groupId ?? crypto.randomUUID(),
              label: base?.groups[0]?.label ?? 'Row',
              minRows: 1,
              fields: layout.rows,
            },
          ]
        : []
    }
    return configure(item, input)
  })
  const revision: GoalRevision = {
    ...previous,
    goalId: previous?.goalId ?? crypto.randomUUID(),
    revisionId: crypto.randomUUID(),
    title,
    state: 'active',
    effectiveFrom: start,
    schedule,
    items,
    ...(input.emoji !== undefined ? { emoji: input.emoji } : previous ? {} : { emoji: '🎯' }),
    ...(input.preferredTime ? { preferredTime: input.preferredTime } : {}),
  }
  if (!previous || !plan) changes.push({ kind: 'revision', revision })
  else {
    const appearance = appearanceChanges(previous, revision)
    changes.push(...appearance)
    const was = previous.items.map((item) =>
      previous!.items.length === 1 && item.label === previous!.title && !input.items
        ? { ...item, label: title }
        : item,
    )
    const rules = canonical(items) !== canonical(was) || canonical(schedule) !== canonical(previous.schedule)
    if (input.date && !rules && !plan.replace) throw new ActionError('invalid_effective_date')
    if (rules || (input.date && start !== previous.effectiveFrom)) {
      changes.push({ kind: 'edit', revision, previousId: previous.revisionId, today, replace: plan.replace })
    } else if (!appearance.length) throw new ActionError('empty_update')
  }
  try {
    return saveChanges(snapshot, changes)
  } catch {
    throw new ActionError('invalid_goal')
  }
}

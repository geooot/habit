import { z } from './schema.ts'
import { assertDate, validateSchedule, windowFor } from './calendar.ts'
import type { Schedule, Entry, Field, GoalRevision, Item, Metric, Test, Values } from './types.js'

const label = z.string().regex(/\S/)
const clock = z.iso.time({ precision: -1 })
const instant = z.iso.datetime()
const scalar = z.union([z.number(), z.string(), z.boolean()])
const values = z.record(label, scalar)
const difficulty = z.int().min(1).max(5)
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' })

const metricSchema = z.strictObject({
  metricId: label,
  label,
  archivedAt: instant.optional(),
  valueType: z.enum(['number', 'boolean', 'text', 'choice', 'date', 'time']),
  unit: label.optional(),
  choices: z
    .array(z.strictObject({ id: label, label }))
    .min(1)
    .optional(),
})

const fieldSchema = z.strictObject({
  fieldId: label,
  metricId: label,
  label,
  required: z.boolean(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  displayUnit: label.optional(),
})

const itemSchema = z.strictObject({
  itemId: label,
  label,
  fields: z.array(fieldSchema),
  groups: z.array(
    z.strictObject({
      groupId: label,
      label,
      minRows: z.int().nonnegative(),
      fields: z.array(fieldSchema),
    }),
  ),
  mode: z.enum(['events', 'onePerWindow']),
  target: z.strictObject({
    measure: z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('entries') }),
      z.strictObject({ op: z.literal('rows'), groupId: label }),
      z.strictObject({ op: z.enum(['present', 'sum', 'mean', 'min', 'max', 'latest']), fieldId: label }),
    ]),
    test: z.discriminatedUnion('op', [
      z.strictObject({ op: z.enum(['atLeast', 'atMost']), value: z.number() }),
      z.strictObject({ op: z.literal('between'), low: z.number(), high: z.number() }),
      z.strictObject({ op: z.literal('equals'), value: scalar }),
    ]),
    requireConfirmation: z.boolean(),
  }),
})

const revisionSchema = z.strictObject({
  goalId: label,
  revisionId: label,
  title: label,
  emoji: z
    .emoji()
    .refine((value) => graphemes.segment(value).containing(0)?.segment === value)
    .optional(),
  preferredTime: clock.optional(),
  effectiveFrom: z.string(),
  schedule: z.unknown(),
  state: z.enum(['active', 'archived']),
  items: z.array(itemSchema).min(1),
})

const entrySchema = z.strictObject({
  entryId: label,
  accountId: label,
  goalId: label,
  revisionId: label,
  itemId: label,
  windowStart: z.string(),
  activityDate: z.string(),
  occurredAt: instant.optional(),
  recordedAt: instant,
  values,
  rows: z.record(label, z.array(z.strictObject({ rowId: label, values }))),
  confirmed: z.boolean(),
  origin: z.strictObject({ sourceId: label, externalKey: label }).optional(),
})

// Validate the serialized change before replay checks its references and history.
const scheduleSchema = z.custom<Schedule>((value) => {
  try {
    validateSchedule(value as Schedule)
    return true
  } catch {
    return false
  }
})
export const changeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('metric'), metric: metricSchema }),
  z.strictObject({
    kind: z.literal('revision'),
    revision: revisionSchema.extend({ schedule: scheduleSchema }),
  }),
  z.strictObject({
    kind: z.literal('appearance'),
    goalId: label,
    patch: revisionSchema.pick({ title: true, emoji: true, preferredTime: true }).partial(),
  }),
  z.strictObject({
    kind: z.literal('edit'),
    previousId: label,
    today: z.string(),
    replace: z.boolean(),
    revision: revisionSchema.extend({ schedule: scheduleSchema }),
  }),
  z.strictObject({ kind: z.literal('cancel'), goalId: label, revisionId: label, today: z.string() }),
  z.strictObject({ kind: z.literal('log'), entry: entrySchema }),
  z.strictObject({ kind: z.literal('correct'), previous: entrySchema, entry: entrySchema }),
  z.strictObject({ kind: z.literal('retract'), previous: entrySchema }),
])

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function unique(ids: string[], kind: string) {
  check(new Set(ids).size === ids.length, `Duplicate ${kind} ID`)
}

export function validateMetric(metric: Metric): void {
  metricSchema.parse(metric)
  if (metric.valueType === 'choice') {
    check(metric.choices, 'Choice metrics need choices')
    unique(
      metric.choices.map((choice) => choice.id),
      'choice',
    )
  } else {
    check(!metric.choices, 'Only choice metrics can define choices')
  }
  check(metric.unit === undefined || metric.valueType === 'number', 'Units require a numeric metric')
}

function metricFor(field: Field, metrics: readonly Metric[]): Metric {
  const metric = metrics.find((candidate) => candidate.metricId === field.metricId)
  check(metric, `Unknown metric ${field.metricId}`)
  return metric
}

function nearlyEqual(a: number, b: number, scale = 0): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b
  return Math.abs(a - b) <= Number.EPSILON * 4 * Math.max(Math.abs(a), Math.abs(b), Math.abs(scale))
}

// Steps are relative to the lower bound or zero. Allow rounding error in decimal units.
function onStep(value: number, base: number, step: number): boolean {
  const nearest = base + Math.round((value - base) / step) * step
  return nearlyEqual(value, nearest, base)
}

function validateValue(value: Values[string], field: Field, metric: Metric) {
  const message = `Invalid ${metric.valueType} value for ${field.fieldId}`
  switch (metric.valueType) {
    case 'number':
      check(typeof value === 'number' && Number.isFinite(value), message)
      check(field.min === undefined || value >= field.min, `Below minimum for ${field.fieldId}`)
      check(field.max === undefined || value <= field.max, `Above maximum for ${field.fieldId}`)
      check(
        field.step === undefined || onStep(value, field.min ?? 0, field.step),
        `Invalid step for ${field.fieldId}`,
      )
      break
    case 'boolean':
      check(typeof value === 'boolean', message)
      break
    case 'text':
      check(typeof value === 'string' && value.trim().length > 0, message)
      break
    case 'choice':
      check(
        metric.choices?.some((choice) => choice.id === value),
        message,
      )
      break
    case 'date':
      check(typeof value === 'string', message)
      assertDate(value)
      break
    case 'time':
      check(clock.safeParse(value).success, message)
      break
  }
}

function numericRange(test: Test): [number, number] {
  switch (test.op) {
    case 'atLeast':
      return [test.value, Infinity]
    case 'atMost':
      return [-Infinity, test.value]
    case 'between':
      check(test.low <= test.high, 'Reversed target bounds')
      return [test.low, test.high]
    case 'equals':
      check(typeof test.value === 'number', 'Expected numeric target')
      return [test.value, test.value]
  }
}

function validateTarget(item: Item, fields: Field[], metrics: readonly Metric[]) {
  const { measure, test, requireConfirmation } = item.target
  const singleton = item.mode === 'onePerWindow'
  check(!requireConfirmation || singleton, 'Confirmation requires one entry per window')
  if (measure.op === 'entries' || measure.op === 'rows') {
    check(
      test.op === 'atLeast' && Number.isSafeInteger(test.value) && test.value > 0,
      'Counts need a positive integer minimum',
    )
    if (measure.op === 'entries') {
      check(!singleton || test.value === 1, 'Unreachable entry count')
    } else {
      check(
        item.groups.some((group) => group.groupId === measure.groupId),
        'Unknown target group',
      )
    }
    return
  }

  const field = fields.find((field) => field.fieldId === measure.fieldId)
  check(field, 'Unknown target field')
  const metric = metricFor(field, metrics)
  if (measure.op === 'present') {
    check(test.op === 'equals' && test.value === true, 'Presence must test equality to true')
    return
  }
  if (measure.op === 'latest' && test.op === 'equals') {
    validateValue(test.value, field, metric)
    return
  }
  check(metric.valueType === 'number', 'Numeric targets require a numeric field')
  const [low, high] = numericRange(test)
  const group = item.groups.find((group) => group.fields.includes(field))
  const many = !singleton || group !== undefined
  let min = field.min ?? -Infinity
  let max = field.max ?? Infinity
  let step = field.step
  const base = field.min ?? 0
  if (step && Number.isFinite(max) && !onStep(max, base, step)) {
    // A 0–10 scale with a step of 3 tops out at 9, even when averaging.
    max = base + Math.floor((max - base) / step) * step
  }
  if (many && measure.op === 'sum') {
    // Find the fewest samples needed to reach the target. More samples may
    // overshoot it, e.g. a sum of 15 is impossible with readings from 9 to 10.
    let samples = field.required ? Math.max(1, group?.minRows ?? 1) : 1
    const count = max > 0 && low > 0 ? low / max : min < 0 && high < 0 ? high / min : 0
    samples = Math.max(samples, nearlyEqual(count, Math.round(count)) ? Math.round(count) : Math.ceil(count))
    min = min < 0 ? -Infinity : min * samples
    max = max > 0 ? Infinity : max * samples
    if (step && !onStep(base, 0, step)) step = undefined
  }
  if (many && measure.op === 'mean') step = undefined
  const start = Math.max(min, low)
  const end = Math.min(max, high)
  check(start <= end || nearlyEqual(start, end), 'Unreachable numeric target')
  if (step && Number.isFinite(start) && Number.isFinite(end)) {
    check(
      onStep(start, base, step) ||
        onStep(end, base, step) ||
        Math.ceil((start - base) / step) <= Math.floor((end - base) / step),
      'Unreachable target step',
    )
  }
}

export function validateRevision(revision: GoalRevision, metrics: readonly Metric[]): void {
  revisionSchema.parse(revision)
  assertDate(revision.effectiveFrom)
  validateSchedule(revision.schedule)
  unique(
    revision.items.map((item) => item.itemId),
    'item',
  )
  for (const item of revision.items) {
    unique(
      item.groups.map((group) => group.groupId),
      'group',
    )
    const fields = [...item.fields, ...item.groups.flatMap((group) => group.fields)]
    unique(
      fields.map((field) => field.fieldId),
      'field',
    )
    for (const field of fields) {
      check(field.fieldId !== 'difficulty' && field.fieldId !== 'note', 'Reserved field ID')
      const metric = metricFor(field, metrics)
      if (metric.valueType !== 'number') {
        check(
          field.min === undefined &&
            field.max === undefined &&
            field.step === undefined &&
            field.displayUnit === undefined,
          'Numeric constraints require a numeric field',
        )
      }
      check(
        field.min === undefined || field.max === undefined || field.min <= field.max,
        'Reversed field bounds',
      )
    }
    validateTarget(item, fields, metrics)
  }
}

function validateValues(values: Values, fields: Field[], metrics: readonly Metric[], topLevel: boolean) {
  for (const id of Object.keys(values)) {
    if (topLevel && id === 'difficulty') {
      difficulty.parse(values[id])
    } else if (topLevel && id === 'note') {
      z.string().parse(values[id])
    } else {
      check(
        fields.some((field) => field.fieldId === id),
        `Unknown field ${id}`,
      )
    }
  }
  for (const field of fields) {
    const value = values[field.fieldId]
    if (Object.hasOwn(values, field.fieldId) && value !== undefined) {
      validateValue(value, field, metricFor(field, metrics))
    } else {
      check(!field.required, `Missing required field ${field.fieldId}`)
    }
  }
}

export function validateEntry(entry: Entry, revision: GoalRevision, metrics: readonly Metric[]): void {
  entrySchema.parse(entry)
  check(entry.goalId === revision.goalId && entry.revisionId === revision.revisionId, 'Wrong goal revision')
  assertDate(entry.activityDate)
  check(
    windowFor(revision, entry.activityDate)?.start === entry.windowStart,
    'Entry outside its active window',
  )
  const item = revision.items.find((item) => item.itemId === entry.itemId)
  check(item, 'Unknown item')
  check(!entry.confirmed || item.mode === 'onePerWindow', 'Only one-per-window entries can be confirmed')
  validateValues(entry.values, item.fields, metrics, true)
  for (const id of Object.keys(entry.rows)) {
    check(
      item.groups.some((group) => group.groupId === id),
      `Unknown group ${id}`,
    )
  }
  const ids: string[] = []
  for (const group of item.groups) {
    const rows = Object.hasOwn(entry.rows, group.groupId) ? (entry.rows[group.groupId] ?? []) : []
    check(rows.length >= group.minRows, `Too few rows for ${group.groupId}`)
    for (const row of rows) {
      ids.push(row.rowId)
      validateValues(row.values, group.fields, metrics, false)
    }
  }
  unique(ids, 'row')
}

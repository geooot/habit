import {
  type Field,
  type GoalRevision,
  type Item,
  type Metric,
  type Snapshot,
  type Task,
  type Values,
} from '@habit/client'

export const metricTypes = {
  number: 'Number',
  text: 'Text',
  boolean: 'Yes or no',
  choice: 'Choice',
  date: 'Date',
  time: 'Time',
} satisfies Record<Metric['valueType'], string>
export const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function latestGoals(snapshot: Snapshot) {
  const history = Map.groupBy(snapshot.revisions, (revision) => revision.goalId)
  return [...history.values()].map((revisions) =>
    revisions.reduce((a, b) => (a.effectiveFrom > b.effectiveFrom ? a : b)),
  )
}

export function scheduleName(schedule: GoalRevision['schedule']) {
  switch (schedule.kind) {
    case 'week':
      return 'Every week'
    case 'days':
      return schedule.weekdays.length === 7
        ? 'Every day'
        : schedule.weekdays.map((d) => weekdays[d - 1]).join(', ')
    case 'interval':
      return 'Every ' + schedule.everyDays + ' days'
  }
}

export { nextStart } from '@habit/client'

export function itemFor(snapshot: Snapshot, task: Task) {
  return snapshot.revisions
    .find((r) => r.revisionId === task.revisionId)!
    .items.find((i) => i.itemId === task.itemId)!
}
export function metricFor(snapshot: Snapshot, field: Field) {
  return snapshot.metrics.find((metric) => metric.metricId === field.metricId)!
}
export function allFields(item: Item) {
  return [...item.fields, ...item.groups.flatMap((group) => group.fields)]
}

export function valueLabel(value: Values[string], metric: Metric) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (metric.choices) return metric.choices.find((choice) => choice.id === value)?.label ?? String(value)
  return String(value) + (metric.unit ? ' ' + metric.unit : '')
}

export function taskLabel(task: Task) {
  return task.title === task.label ? task.title : task.title + ' · ' + task.label
}

export function totalLabel(snapshot: Snapshot, task: Task) {
  const item = itemFor(snapshot, task)
  const { measure, test } = item.target
  const field =
    'fieldId' in measure ? allFields(item).find((field) => field.fieldId === measure.fieldId) : undefined
  const unit = field && metricFor(snapshot, field).unit
  if (measure.op === 'present') return task.actual ? 'Recorded' : 'Record ' + field!.label
  const target = task.target === null ? '' : (test.op === 'atMost' ? ' / limit ' : ' of ') + task.target
  return String(task.actual ?? 0) + target + (unit ? ' ' + unit : field ? ' ' + field.label : '')
}

// Older goals and goals created by agents use the generic label "Row".
export function groupLabel(label?: string) {
  return !label || label === 'Row' ? 'Reading' : label
}

export function measurementLabel(metric: Metric, label = metric.label) {
  const unit = metric.unit
  return unit && unit.toLowerCase() !== label.toLowerCase() ? label + ' (' + unit + ')' : label
}

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Entry, Field, GoalRevision, Item, Measure, Metric, Test, Values } from '../src/types.js'
import { validateEntry, validateMetric, validateRevision } from '../src/validate.ts'

const metrics: Metric[] = [
  { metricId: 'rh', label: 'Humidity', valueType: 'number', unit: '%' },
  { metricId: 'room', label: 'Room', valueType: 'text' },
  { metricId: 'open', label: 'Window open', valueType: 'boolean' },
  { metricId: 'weather', label: 'Weather', valueType: 'choice', choices: [{ id: 'sun', label: 'Sunny' }] },
  { metricId: 'date', label: 'Last calibration', valueType: 'date' },
  { metricId: 'time', label: 'Alarm', valueType: 'time' },
]

const humidity: Field = {
  fieldId: 'reading',
  metricId: 'rh',
  label: 'Humidity',
  required: true,
  min: 0,
  max: 100,
  step: 0.1,
}
const room: Field = { fieldId: 'location', metricId: 'room', label: 'Room name', required: true }
const item: Item = {
  itemId: 'sensor',
  label: 'Check sensor',
  fields: [
    humidity,
    room,
    ...metrics.slice(2).map((metric) => ({
      fieldId: metric.metricId,
      metricId: metric.metricId,
      label: metric.label,
      required: false,
    })),
  ],
  groups: [],
  mode: 'events',
  target: {
    measure: { op: 'latest', fieldId: 'reading' },
    test: { op: 'between', low: 40, high: 60 },
    requireConfirmation: false,
  },
}

const revision: GoalRevision = {
  goalId: 'humidity',
  revisionId: 'first',
  state: 'active',
  effectiveFrom: '2027-01-06',
  title: 'Check indoor humidity',
  emoji: '👩🏽‍💻',
  preferredTime: '08:30',
  schedule: { kind: 'week' },
  items: [item],
}

const entry: Entry = {
  entryId: 'event',
  accountId: 'user',
  goalId: revision.goalId,
  revisionId: revision.revisionId,
  itemId: item.itemId,
  activityDate: '2027-01-06',
  windowStart: '2027-01-04',
  recordedAt: '2027-01-09T14:00:00Z',
  values: { reading: 0, location: 'Hall' },
  rows: {},
  confirmed: false,
}

function revisionWith(changes: Partial<Item>): GoalRevision {
  return { ...revision, items: [{ ...item, ...changes }] }
}

test('custom metric types, labels, units and choice IDs', () => {
  metrics.forEach(validateMetric)
  const choice: Metric = { metricId: 'c', label: 'Color', valueType: 'choice' }
  const blue = { id: 'b', label: 'Blue' }
  for (const invalid of [
    choice,
    { ...choice, choices: [] },
    { ...choice, choices: [blue, blue] },
    { ...choice, choices: [blue], unit: 'kg' },
    { ...choice, valueType: 'text', choices: [blue] },
    { ...choice, valueType: 'number', label: ' ' },
  ] satisfies Metric[]) {
    assert.throws(() => validateMetric(invalid))
  }
  const unexpected = { ...choice, choices: [blue], misspelled: true }
  assert.throws(() => validateMetric(unexpected))
})

test('zero, false, valid choices, clock times and dates are observations', () => {
  validateRevision(revision, metrics)
  validateEntry(entry, revision, metrics)
  validateEntry(
    {
      ...entry,
      values: {
        ...entry.values,
        reading: 0.3,
        open: false,
        weather: 'sun',
        date: '2028-02-29',
        time: '00:00',
        difficulty: 1,
        note: 'Dry',
      },
    },
    revision,
    metrics,
  )
})

test('invalid, missing and undeclared field values are rejected', () => {
  assert.throws(
    () => validateEntry({ ...entry, values: { reading: 0 } }, revision, metrics),
    /required field location/,
  )
  const invalid: Values[] = [
    { reading: -0.1 },
    { reading: 100.1 },
    { reading: 0.25 },
    { reading: '40' },
    { reading: Infinity },
    { open: 'false' },
    { location: false },
    { location: ' ' },
    { weather: 'Sunny' },
    { date: '2027-02-29' },
    { time: '24:00' },
    { missing: 1 },
    { constructor: true },
    { note: false },
    { difficulty: 0 },
    { difficulty: 1.5 },
    { difficulty: 6 },
  ]
  for (const patch of invalid) {
    assert.throws(
      () => validateEntry({ ...entry, values: { ...entry.values, ...patch } }, revision, metrics),
      JSON.stringify(patch),
    )
  }
})

test('entry identity, calendar window, timestamp, unknown groups and confirmation', () => {
  for (const changes of [
    { itemId: 'other' },
    { revisionId: 'other' },
    { goalId: 'other' },
    { accountId: '' },
    { activityDate: '2027-01-05' },
    { activityDate: '2027-01-11' },
    { windowStart: '2027-01-06' },
    { recordedAt: 'not an instant' },
    { occurredAt: '2027-01-06T07:00:00' },
    { rows: { unknown: [] } },
    { confirmed: true },
  ] satisfies Partial<Entry>[]) {
    assert.throws(() => validateEntry({ ...entry, ...changes }, revision, metrics))
  }
  assert.throws(() => validateEntry(entry, { ...revision, state: 'archived' }, metrics))
  const confirmable = revisionWith({
    mode: 'onePerWindow',
    target: { ...item.target, requireConfirmation: true },
  })
  validateRevision(confirmable, metrics)
  validateEntry({ ...entry, confirmed: true }, confirmable, metrics)
})

test('form definition checks names, references, reserved IDs, bounds and step', () => {
  for (const changes of [
    { items: [] },
    { items: [item, item] },
    { emoji: '🎯🎯' },
    { emoji: 'x' },
    { preferredTime: '12:61' },
    { title: ' ' },
    { effectiveFrom: '2027-02-30' },
    { schedule: { kind: 'days', weekdays: [] } },
  ] satisfies Partial<GoalRevision>[]) {
    assert.throws(() => validateRevision({ ...revision, ...changes }, metrics))
  }
  const extra = { ...humidity, fieldId: 'extra' }
  for (const field of [
    { ...extra, fieldId: 'difficulty' },
    { ...extra, fieldId: 'note' },
    { ...extra, metricId: 'missing' },
    { ...extra, min: 101 },
    { ...extra, step: 0 },
    { ...extra, step: NaN },
    { ...room, min: 0 },
  ]) {
    assert.throws(() => validateRevision(revisionWith({ fields: [humidity, field] }), metrics))
  }
  assert.throws(
    () =>
      validateRevision(
        revisionWith({ groups: [{ groupId: 'g', label: 'More', minRows: 0, fields: [room] }] }),
        metrics,
      ),
    /Duplicate field/,
  )
})

test('target operands agree with the metric, aggregate, mode and available range', () => {
  function target(measure: Measure, test: Test, mode: Item['mode'] = 'events') {
    validateRevision(revisionWith({ mode, target: { measure, test, requireConfirmation: false } }), metrics)
  }
  const latest: Measure = { op: 'latest', fieldId: 'reading' }
  const minimum: Test = { op: 'atLeast', value: 2 }
  for (const [measure, test] of [
    [{ op: 'entries' }, { op: 'atLeast', value: 0 }],
    [{ op: 'entries' }, { op: 'atLeast', value: 1.5 }],
    [{ op: 'entries' }, { op: 'equals', value: 1 }],
    [{ op: 'rows', groupId: 'missing' }, minimum],
    [{ op: 'sum', fieldId: 'location' }, minimum],
    [{ op: 'latest', fieldId: 'open' }, minimum],
    [
      { op: 'present', fieldId: 'open' },
      { op: 'equals', value: false },
    ],
    [{ op: 'mean', fieldId: 'missing' }, minimum],
    [
      { op: 'latest', fieldId: 'weather' },
      { op: 'equals', value: 'Sunny' },
    ],
    [latest, { op: 'between', low: 40, high: 39 }],
    [latest, { op: 'between', low: 40.01, high: 40.02 }],
    [latest, { op: 'atLeast', value: 101 }],
    [latest, { op: 'equals', value: '42' }],
  ] satisfies [Measure, Test][]) {
    assert.throws(() => target(measure, test), JSON.stringify([measure, test]))
  }
  assert.throws(() => target({ op: 'entries' }, minimum, 'onePerWindow'))
  assert.throws(() =>
    validateRevision(revisionWith({ target: { ...item.target, requireConfirmation: true } }), metrics),
  )
  target({ op: 'latest', fieldId: 'open' }, { op: 'equals', value: false })
  target({ op: 'present', fieldId: 'location' }, { op: 'equals', value: true })
  target({ op: 'mean', fieldId: 'reading' }, { op: 'equals', value: 10.05 })
  target({ op: 'sum', fieldId: 'reading' }, { op: 'atLeast', value: 120 })
  assert.throws(() =>
    target({ op: 'sum', fieldId: 'reading' }, { op: 'atLeast', value: 120 }, 'onePerWindow'),
  )
})

test('repeated rows have their own required fields, row IDs and minimum count', () => {
  const group = { groupId: 'samples', label: 'Samples', minRows: 1, fields: [humidity] }
  const repeated = revisionWith({ fields: [room], groups: [group] })
  validateRevision(repeated, metrics)
  validateRevision(
    revisionWith({
      fields: [room],
      groups: [group],
      target: {
        ...item.target,
        measure: { op: 'rows', groupId: 'samples' },
        test: { op: 'atLeast', value: 2 },
      },
    }),
    metrics,
  )
  const row = { rowId: 'r1', values: { reading: 42 } }
  const sample = { ...entry, values: { location: 'Hall' }, rows: { samples: [row] } }
  validateEntry(sample, repeated, metrics)
  for (const samples of [
    [],
    [row, row],
    [{ ...row, values: {} }],
    [{ ...row, values: { reading: 42, difficulty: 1 } }],
    [{ ...row, values: { reading: 101 } }],
  ]) {
    assert.throws(() => validateEntry({ ...sample, rows: { samples } }, repeated, metrics))
  }
  assert.throws(() => validateEntry({ ...sample, rows: {} }, repeated, metrics))
})

test('numeric reachability uses the stepped range and possible sample counts', () => {
  function numeric(field: Partial<Field>, op: 'sum' | 'mean', value: number) {
    return revisionWith({
      fields: [{ ...humidity, ...field }, room],
      target: {
        measure: { op, fieldId: 'reading' },
        test: { op: 'equals', value },
        requireConfirmation: false,
      },
    })
  }
  assert.throws(() => validateRevision(numeric({ min: 9, max: 10 }, 'sum', 15), metrics))
  assert.throws(() => validateRevision(numeric({ max: 10, step: 3 }, 'mean', 10), metrics))
  validateRevision(numeric({ min: 0.1, max: 0.1 }, 'sum', 0.3), metrics)
  const offset = numeric({ min: 60, max: 100 }, 'mean', 60.1)
  validateRevision(offset, metrics)
  validateEntry({ ...entry, values: { ...entry.values, reading: 60.1 } }, offset, metrics)
})

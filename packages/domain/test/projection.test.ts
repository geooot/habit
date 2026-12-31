import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyChange,
  createSnapshot,
  dayView,
  goalProgress,
  metricHistory,
  windowFor,
  type Entry,
  type Field,
  type GoalRevision,
  type Item,
  type Metric,
  type Snapshot,
  type Values,
} from '../src/index.ts'

const monday = '2027-01-04'
const blank = createSnapshot('local', 'America/Los_Angeles')
function field(id: string, required = true): Field {
  return { fieldId: id, metricId: id, label: id, required }
}
function define(state: Snapshot, id: string, valueType: Metric['valueType'] = 'number') {
  return applyChange(state, { kind: 'metric', metric: { metricId: id, label: id, valueType } })
}
function item(id: string, count = 1): Item {
  return {
    itemId: id,
    label: id,
    mode: 'events',
    fields: [],
    groups: [],
    target: { measure: { op: 'entries' }, test: { op: 'atLeast', value: count }, requireConfirmation: false },
  }
}
function goal(id: string, items: Item[], weekly = false): GoalRevision {
  return {
    goalId: id,
    title: id,
    revisionId: id + '-1',
    effectiveFrom: monday,
    state: 'active',
    schedule: weekly ? { kind: 'week' } : { kind: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] },
    items,
  }
}
function add(state: Snapshot, revision: GoalRevision) {
  return applyChange(state, { kind: 'revision', revision })
}
function entry(r: GoalRevision, id: string, values: Values = {}, date = monday): Entry {
  return {
    entryId: id,
    goalId: r.goalId,
    revisionId: r.revisionId,
    accountId: blank.accountId,
    itemId: r.items[0].itemId,
    windowStart: windowFor(r, date)!.start,
    activityDate: date,
    recordedAt: '2027-01-07T01:23:00Z',
    values,
    rows: {},
    confirmed: false,
  }
}
function log(state: Snapshot, entry: Entry) {
  return applyChange(state, { kind: 'log', entry })
}
function correct(state: Snapshot, previous: Entry, changes: Partial<Entry>) {
  return applyChange(state, { kind: 'correct', previous, entry: { ...previous, ...changes } })
}

test('a weekly total never changes daily denominators or the original target after a revision', () => {
  const cardio = item('cardio')
  cardio.fields = [{ ...field('minutes'), min: 0 }]
  cardio.target = {
    measure: { op: 'sum', fieldId: 'minutes' },
    test: { op: 'atLeast', value: 120 },
    requireConfirmation: false,
  }
  const r = goal('exercise', [cardio], true),
    shower = goal('shower', [item('shower')]),
    brush = goal('brush', [item('brush', 2)])
  let s = add(add(add(define(blank, 'minutes'), r), shower), brush)
  const tue = '2027-01-05',
    fri = '2027-01-08'
  s = log(log(s, entry(shower, 'clean', {}, tue)), entry(brush, 'brush', {}, tue))
  assert.equal(dayView(s, tue).dailyScore, 0.75)
  s = log(s, entry(r, 'morning', { minutes: 40 }, tue))
  assert.equal(dayView(s, monday).weeklyScore, 1 / 3)
  s = log(s, entry(r, 'evening', { minutes: 80 }, fri))
  const next = structuredClone(r)
  next.revisionId = 'new'
  next.effectiveFrom = '2027-01-11'
  next.items[0].target.test = { op: 'atLeast', value: 150 }
  s = add(s, next)
  assert.equal(dayView(s, tue).dailyScore, 0.75)
  assert.equal(dayView(s, fri).dailyScore, 0)
  assert.equal(dayView(s, monday).weeklyScore, 1)
  assert.equal(dayView(s, monday).weekly[0].target, 120)
  assert.equal(dayView(s, next.effectiveFrom).weeklyScore, 0)
  assert.equal(dayView(s, next.effectiveFrom).weekly[0].target, 150)
  assert.deepEqual(
    dayView(s, tue),
    dayView({ ...s, entries: s.entries.toReversed(), revisions: s.revisions.toReversed() }, tue),
  )
  assert.throws(() => add(s, { ...r, title: 'Changed' }), /cannot be edited/)
  assert.throws(() => {
    s.revisions[0].items[0].label = 'Overwrite'
  }, TypeError)
  assert.throws(() => log(s, entry(r, 'stale', { minutes: 80 }, next.effectiveFrom)), /Inactive/)
})

test('sets are observations, performances are entries, and the ring weights goals equally', () => {
  const exercises = ['Squat', 'Row', 'Press'].map((id) => ({
    ...item(id, 2),
    groups: [{ groupId: 'sets', label: 'Sets', minRows: 1, fields: [field('reps')] }],
  }))
  const r = goal('Full body', exercises, true)
  let s = add(add(define(blank, 'reps'), r), goal('Other', [item('walk')], true))
  for (const [i, itemId] of ['Squat', 'Squat', 'Squat', 'Row', 'Press', 'Press'].entries()) {
    s = log(s, {
      ...entry(r, String(i)),
      itemId,
      rows: { sets: [1, 2, 3].map((n) => ({ rowId: String(n), values: { reps: 8 } })) },
    })
    if (i === 1) {
      const tasks = dayView(s, monday).weekly
      assert.equal(tasks.find((t) => t.itemId === 'Squat')?.settled, true)
      assert.equal(tasks.find((t) => t.itemId === 'Row')?.actual, 0)
      assert.equal(metricHistory(s, r.goalId, 'Squat', 'reps').length, 6)
    }
  }
  assert.equal(dayView(s, monday).weeklyScore, 5 / 12)
  assert.deepEqual(
    goalProgress(dayView(s, monday).weekly).map((goal) => goal.score),
    [5 / 6, 0],
  )
  assert.equal(dayView(s, monday).dailyScore, null)
})

test('correcting a piano attempt reopens the task and stale corrections cannot overwrite it', () => {
  const piano = item('piano')
  piano.groups = [{ groupId: 'attempts', label: 'Attempts', minRows: 1, fields: [field('tempo')] }]
  piano.target.measure = { op: 'max', fieldId: 'tempo' }
  piano.target.test = { op: 'atLeast', value: 90 }
  const r = goal('Practice', [piano])
  const rows = (last: number) => ({
    attempts: [75, 80, last].map((tempo, i) => ({ rowId: String(i), values: { tempo } })),
  })
  const e = { ...entry(r, 'performance'), rows: rows(92) }
  const s = log(add(define(blank, 'tempo'), r), e)
  assert.equal(dayView(s, monday).dailyScore, 1)
  const edited = correct(s, e, { rows: rows(85) })
  assert.equal(dayView(edited, monday).dailyScore, 0)
  assert.equal(dayView(edited, monday).daily[0].actual, 85)
  assert.throws(() => correct(edited, e, { rows: rows(95) }), /changed/)
})

test('custom fields distinguish absence, false and zero, and order latest independently of arrival', () => {
  const room = item('room')
  room.fields = [field('humidity'), field('name'), field('fan', false)]
  room.target.measure = { op: 'latest', fieldId: 'humidity' }
  room.target.test = { op: 'between', low: 40, high: 60 }
  const s = define(define(define(blank, 'humidity'), 'name', 'text'), 'fan', 'boolean')
  const r = goal('House', [room])
  const zero = entry(r, 'a', { humidity: 0, name: 'Hall', fan: false })
  const good = entry(r, 'b', { humidity: 50, name: 'Bedroom' })
  const complete = log(log(add(s, r), good), zero)
  assert.equal(dayView(complete, monday).dailyScore, 1)
  assert.deepEqual(
    metricHistory(complete, 'House', 'room', 'humidity').map((x) => x.value),
    [0, 50],
  )
  assert.deepEqual(
    metricHistory(complete, 'House', 'room', 'fan').map((x) => x.value),
    [false],
  )
  assert.throws(() => log(complete, entry(r, 'bad', { humidity: 40 })), /Missing/)
  for (const op of ['present', 'latest'] as const) {
    const sensor = {
      ...room,
      target: {
        measure: { op, fieldId: 'fan' },
        test: { op: 'equals' as const, value: true },
        requireConfirmation: false,
      },
    }
    const empty = add(s, goal('House', [sensor]))
    assert.equal(dayView(log(empty, good), monday).dailyScore, 0)
    assert.equal(dayView(log(empty, zero), monday).dailyScore, op === 'present' ? 1 : 0)
  }
})

test('one editable limit requires confirmation, then settles over-limit with zero credit', () => {
  const limit = item('intake')
  limit.mode = 'onePerWindow'
  limit.fields = [field('kcal')]
  limit.target = {
    measure: { op: 'latest', fieldId: 'kcal' },
    test: { op: 'atMost', value: 2000 },
    requireConfirmation: true,
  }
  const r = goal('Food', [limit])
  let s = add(define(blank, 'kcal'), r)
  assert.equal(dayView(s, monday).daily[0].actual, null)
  const e = entry(r, 'calories', { kcal: 1950 })
  s = log(s, e)
  assert.equal(dayView(s, monday).dailyScore, 0)
  assert.throws(() => log(s, { ...e, entryId: 'duplicate' }), /existing reading/)
  s = correct(s, e, { confirmed: true })
  assert.equal(dayView(s, monday).dailyScore, 1)
  s = correct(s, s.entries[0], { values: { kcal: 2050 } })
  assert.equal(s.entries[0].confirmed, false)
  s = correct(s, s.entries[0], { confirmed: true })
  const result = dayView(s, monday).daily[0]
  assert.equal(result.score, 0)
  assert.equal(result.settled, true)
  assert.equal(result.actual, 2050)
})

test('backfill stays on Wednesday, repeated observations are unique and archive preserves history', () => {
  const weight = item('weight')
  weight.fields = [field('kg')]
  weight.target = {
    measure: { op: 'present', fieldId: 'kg' },
    test: { op: 'equals', value: true },
    requireConfirmation: false,
  }
  const r = goal('Weight', [weight])
  r.schedule = { kind: 'days', weekdays: [3] }
  const wed = '2027-01-06'
  const e = {
    ...entry(r, 'weight-event', { kg: 80 }, wed),
    origin: { sourceId: 'source', externalKey: 'reading' },
  }
  let s = log(add(define(blank, 'kg'), r), e)
  assert.equal(log(s, e), s)
  assert.throws(() => log(s, { ...e, entryId: 'copy' }), /source observation/)
  assert.throws(() => log(s, { ...e, entryId: 'foreign', accountId: 'someone' }), /account/)
  assert.throws(() => add(s, { ...r, revisionId: 'other', effectiveFrom: wed }), /displace/)
  s = add(s, { ...r, state: 'archived', revisionId: 'archived', effectiveFrom: '2027-01-07' })
  assert.equal(dayView(s, wed).dailyScore, 1)
  assert.equal(dayView(s, '2027-01-07').dailyScore, null)
  assert.equal(dayView(s, '2027-01-13').dailyScore, null)
})

test('decimal readings sum without losing threshold credit', () => {
  const measure = item('water')
  measure.fields = [field('litres')]
  measure.target.measure = { op: 'sum', fieldId: 'litres' }
  measure.target.test = { op: 'atLeast', value: 0.8 }
  const r = goal('Drink', [measure])
  const s = log(
    log(add(define(blank, 'litres'), r), entry(r, '1', { litres: 0.7 })),
    entry(r, '2', { litres: 0.1 }),
  )
  assert.equal(dayView(s, monday).daily[0].actual, 0.8)
  assert.equal(dayView(s, monday).dailyScore, 1)
})

test('repeated fields support row counts and ordered aggregates with missing observations', () => {
  const s = define(blank, 'pace')
  for (const [op, expected] of [
    ['rows', 3],
    ['latest', 8],
    ['mean', 6],
    ['min', 4],
    ['max', 8],
    ['sum', 12],
  ] as const) {
    const session = item('intervals')
    session.groups = [{ groupId: 'laps', label: 'Laps', minRows: 1, fields: [field('pace', false)] }]
    session.target.measure = op === 'rows' ? { op, groupId: 'laps' } : { op, fieldId: 'pace' }
    session.target.test = { op: 'atLeast', value: expected }
    const r = goal('Run', [session])
    const e = entry(r, 'training')
    e.rows.laps = [
      { rowId: 'one', values: { pace: 4 } },
      { rowId: 'two', values: {} },
      { rowId: 'three', values: { pace: 8 } },
    ]
    const task = dayView(log(add(s, r), e), monday).daily[0]
    assert.equal(task.actual, expected)
    assert.equal(task.score, 1)
  }
})

test('a confirmed shortfall settles with no partial credit and a note keeps confirmation', () => {
  const reading = item('reading')
  reading.fields = [field('pages')]
  reading.mode = 'onePerWindow'
  reading.target = {
    measure: { op: 'sum', fieldId: 'pages' },
    test: { op: 'atLeast', value: 100 },
    requireConfirmation: true,
  }
  const r = goal('Read', [reading], true)
  const pending = log(add(define(blank, 'pages'), r), entry(r, 'first', { pages: 75 }))
  const accepted = correct(pending, pending.entries[0], { confirmed: true })
  const annotated = correct(accepted, accepted.entries[0], { values: { pages: 75, note: 'Busy week' } })
  const task = dayView(annotated, monday).weekly[0]
  assert.equal(task.score, 0)
  assert.equal(task.settled, true)
})

test('a reading target ignores missing focus and editing pages updates the entire week', () => {
  const reading = item('chapter')
  reading.fields = [field('pages'), field('title'), field('focus', false)]
  reading.target.measure = { op: 'sum', fieldId: 'pages' }
  reading.target.test = { op: 'atLeast', value: 100 }
  const r = goal('Read', [reading], true)
  const s = add(define(define(define(blank, 'pages'), 'title', 'text'), 'focus'), r)
  const first = entry(r, 'one', { pages: 35, title: 'Walden', focus: 4 })
  const second = entry(r, 'two', { pages: 40, title: 'Walden' }, '2027-01-07')
  const current = log(log(s, first), second)
  assert.equal(dayView(current, monday).weeklyScore, 0.75)
  assert.deepEqual(
    metricHistory(current, 'Read', 'chapter', 'focus').map((p) => p.value),
    [4],
  )
  const edited = correct(current, second, { values: { ...second.values, pages: 65 } })
  assert.equal(dayView(edited, monday).weeklyScore, 1)
  assert.equal(dayView(edited, '2027-01-10').weeklyScore, 1)
})

test('undo unlocks setup without reviving a retracted entry or changing unrelated goals', () => {
  const walk = goal('walk', [item('walk')])
  const other = goal('other', [item('other')])
  const first = entry(walk, 'first')
  const used = log(log(add(add(blank, walk), other), entry(other, 'other')), first)
  const undone = applyChange(used, { kind: 'retract', previous: first })
  const updated = applyChange(undone, {
    kind: 'edit',
    today: monday,
    previousId: walk.revisionId,
    replace: true,
    revision: { ...walk, revisionId: 'new', effectiveFrom: '2027-01-06', schedule: { kind: 'week' } },
  })
  assert.equal(updated.revisions.length, 2)
  assert.equal(dayView(updated, monday).daily.length, 1)
  assert.equal(dayView(updated, '2027-01-06').weekly[0].revisionId, walk.revisionId)
  assert.equal(log(updated, first), updated)
  assert.equal(updated.entries[0].goalId, other.goalId)
})

test('a replacement that discovers a weekly reading waits until the following Monday', () => {
  const original = goal('walk', [item('walk')], true)
  const active = log(add(blank, original), entry(original, 'first', {}, '2027-01-08'))
  const revised = applyChange(active, {
    kind: 'edit',
    revision: { ...original, revisionId: 'updated', items: [item('walk', 4)] },
    previousId: original.revisionId,
    today: '2027-01-06',
    replace: true,
  })
  assert.equal(revised.revisions[1].effectiveFrom, '2027-01-11')
  assert.equal(dayView(revised, '2027-01-10').weekly[0].score, 1)
  assert.equal(dayView(revised, '2027-01-11').weekly[0].target, 4)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addDays,
  assertDate,
  isoWeek,
  localDate,
  revisionAt,
  validateSchedule,
  validateTimeline,
  windowFor,
} from '../src/calendar.ts'
import type { GoalRevision, Schedule } from '../src/types.js'

function revision(schedule: Schedule, effectiveFrom = '2027-01-01'): GoalRevision {
  return {
    goalId: 'g',
    revisionId: 'r-' + effectiveFrom,
    title: 'Read',
    effectiveFrom,
    state: 'active',
    schedule,
    items: [],
  }
}

test('local dates are real Gregorian dates with a fixed-width representation', () => {
  for (const invalid of [
    '2027-02-29',
    '2027-04-31',
    '2027-00-01',
    '2027-13-01',
    '2027-03-00',
    '2027-3-1',
    '2027-03-01T00:00:00Z',
    '0000-01-01',
    '',
  ]) {
    assert.throws(() => assertDate(invalid))
  }
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.equal(addDays('2100-03-01', -1), '2100-02-28')
  assert.equal(addDays('0099-12-31', 1), '0100-01-01')
  assert.throws(() => addDays('9999-12-31', 1))
  assert.throws(() => addDays('2027-01-01', 1.5))
})

test('home-zone midnight follows both DST transitions, independent of the device clock', () => {
  const zone = 'America/Los_Angeles'
  assert.equal(localDate('2027-03-14T07:59:59.999Z', zone), '2027-03-13')
  assert.equal(localDate('2027-03-14T08:00:00Z', zone), '2027-03-14')
  assert.equal(localDate('2027-03-15T07:00:00Z', zone), '2027-03-15')
  assert.equal(localDate('2027-11-07T01:30:00-07:00', zone), '2027-11-07')
  assert.equal(localDate('2027-11-07T01:30:00-08:00', zone), '2027-11-07')
  assert.equal(localDate('2027-11-08T07:59:59Z', zone), '2027-11-07')
  assert.equal(localDate('2027-11-08T08:00:00Z', zone), '2027-11-08')
  assert.equal(localDate('2027-01-01T07:00:00Z', 'Asia/Tokyo'), '2027-01-01')
  assert.equal(localDate('2027-01-01T07:00:00Z', zone), '2026-12-31')
})

test('invalid dates, ambiguous timestamps and invalid home zones are rejected', () => {
  for (const invalid of [
    '2027-03-14',
    '2027-03-14T01:00:00',
    '2027-02-29T01:00:00Z',
    '2027-01-01T24:00:00Z',
  ]) {
    assert.throws(() => localDate(invalid, 'UTC'))
  }
  for (const zone of ['', '+03:00', 'Invalid/Nowhere']) {
    assert.throws(() => localDate('2027-03-14T08:00:00Z', zone))
  }
})

test('the ISO week-year can differ from the calendar year in either direction', () => {
  assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53, start: '2026-12-28' })
  assert.deepEqual(isoWeek('2027-01-03'), { year: 2026, week: 53, start: '2026-12-28' })
  assert.deepEqual(isoWeek('2027-01-04'), { year: 2027, week: 1, start: '2027-01-04' })
  assert.deepEqual(isoWeek('2029-12-31'), { year: 2030, week: 1, start: '2029-12-31' })
})

test('a weekday task covers only its due day and never rolls into Monday', () => {
  const groceries = revision({ kind: 'days', weekdays: [7] })
  assert.deepEqual(windowFor(groceries, '2027-01-03'), { start: '2027-01-03', end: '2027-01-04' })
  assert.equal(windowFor(groceries, '2027-01-04'), null)
  const daily = revision({ kind: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] })
  for (let i = 0; i < 7; i++) {
    const date = addDays('2027-01-01', i)
    assert.deepEqual(windowFor(daily, date), { start: date, end: addDays(date, 1) })
  }
})

test('laundry stays on its original cadence across the Los Angeles spring clock change', () => {
  const anchor = localDate('2027-03-01T08:00:00Z', 'America/Los_Angeles')
  const laundry = revision({ kind: 'interval', anchor, everyDays: 14 })
  const dates = Array.from({ length: 45 }, (_, i) => addDays(anchor, i - 14))
  assert.deepEqual(
    dates.filter((date) => windowFor(laundry, date)),
    ['2027-03-01', '2027-03-15', '2027-03-29'],
  )
  assert.deepEqual(windowFor(laundry, '2027-03-15'), { start: '2027-03-15', end: '2027-03-16' })
})

test('a first partial week uses the Monday key and only becomes visible on activation', () => {
  const cardio = revision({ kind: 'week' }, '2027-01-06')
  const first = { start: '2027-01-04', end: '2027-01-11' }
  assert.equal(windowFor(cardio, '2027-01-05'), null)
  assert.deepEqual(windowFor(cardio, '2027-01-06'), first)
  assert.deepEqual(windowFor(cardio, '2027-01-10'), first)
  assert.deepEqual(windowFor(cardio, '2027-01-11'), { start: '2027-01-11', end: '2027-01-18' })
})

test('revision dates are inclusive, archives stop work, and upload order is irrelevant', () => {
  const first = revision({ kind: 'week' }, '2027-01-06')
  const next = revision({ kind: 'week' }, '2027-01-11')
  const archived = revision({ kind: 'week' }, '2027-01-18')
  archived.state = 'archived'
  const timeline = Object.freeze([next, archived, first])
  validateTimeline(timeline)
  assert.equal(revisionAt(timeline, '2027-01-05'), undefined)
  assert.equal(revisionAt(timeline, '2027-01-10'), first)
  assert.equal(revisionAt(timeline, '2027-01-11'), next)
  assert.equal(revisionAt(timeline, '2027-01-18'), archived)
  assert.equal(windowFor(archived, '2027-01-18'), null)
})

test('invalid schedule objects cannot silently create daily tasks', () => {
  for (const schedule of [
    null,
    undefined,
    {},
    { kind: 'year' },
    { kind: 'week', weekdays: [1] },
    ...[[], [0], [8], [1.1], [7, 7], ['1'], null].map((weekdays) => ({ kind: 'days', weekdays })),
    ...[0, -1, 1.2, NaN, Infinity].map((everyDays) => ({
      kind: 'interval',
      anchor: '2027-01-01',
      everyDays,
    })),
    { kind: 'interval', anchor: '2027-02-29', everyDays: 1 },
  ]) {
    assert.throws(() => validateSchedule(schedule as Schedule))
  }
  validateSchedule({ kind: 'week' })
  validateSchedule({ kind: 'days', weekdays: [7, 3] })
  validateSchedule({ kind: 'interval', anchor: '2027-01-01', everyDays: 14 })
})

test('revisions cannot split a weekly window or yield ambiguous history', () => {
  const weekly = revision({ kind: 'week' }, '2027-01-04')
  const daily = revision({ kind: 'days', weekdays: [1, 2, 3, 4, 5, 6, 7] }, '2027-01-04')
  const midweek = revision({ kind: 'week' }, '2027-01-06')
  const monday = revision({ kind: 'week' }, '2027-01-11')
  assert.throws(() => validateTimeline([weekly, midweek]), /Monday/)
  assert.throws(() => validateTimeline([daily, midweek]), /Monday/)
  assert.throws(() => validateTimeline([weekly, { ...midweek, schedule: daily.schedule }]), /Monday/)
  assert.throws(() => validateTimeline([weekly, { ...weekly, revisionId: 'other' }]), /same day/)
  assert.throws(() => validateTimeline([weekly, { ...monday, revisionId: weekly.revisionId }]), /Duplicate/)
  assert.throws(() => validateTimeline([weekly, { ...monday, goalId: 'another' }]), /Mixed/)
  validateTimeline([daily, monday])
  validateTimeline([
    daily,
    { ...midweek, schedule: { kind: 'interval', anchor: '2027-01-06', everyDays: 14 } },
  ])
})

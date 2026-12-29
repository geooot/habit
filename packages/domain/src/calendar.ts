import type { LocalDate, Schedule, GoalRevision, Weekday } from './types.js'

// Use UTC midnight only as a coordinate for calendar arithmetic. A local
// calendar day can span 23 or 25 elapsed hours in the user's home zone.
const dayMs = 86_400_000

function dayNumber(date: LocalDate): number {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) {
    throw new RangeError('Expected a local date in YYYY-MM-DD format')
  }
  const midnight = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date) {
    throw new RangeError('Invalid calendar date')
  }
  return midnight.getTime() / dayMs
}

export function assertDate(date: string): void {
  dayNumber(date)
}

export function localDate(instant: string, timeZone: string): LocalDate {
  if (
    typeof instant !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      instant,
    )
  ) {
    throw new RangeError('Expected an ISO instant with an explicit offset')
  }
  assertDate(instant.slice(0, 10))
  if (typeof timeZone !== 'string' || !timeZone || /^[+-]/.test(timeZone)) {
    throw new RangeError('Expected an IANA time zone')
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    era: 'short',
  })
  const parts = formatter.formatToParts(new Date(instant))
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  if (part('era') !== 'AD') throw new RangeError('Date outside supported calendar range')
  const date = `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`
  assertDate(date)
  return date
}

export function addDays(date: LocalDate, n: number): LocalDate {
  if (!Number.isSafeInteger(n)) throw new RangeError('Expected a whole number of days')
  const result = new Date((dayNumber(date) + n) * dayMs)
  const year = result.getUTCFullYear()
  if (!(year >= 1 && year <= 9999)) throw new RangeError('Date outside supported calendar range')
  return result.toISOString().slice(0, 10)
}

function weekday(date: LocalDate): Weekday {
  return (new Date(dayNumber(date) * dayMs).getUTCDay() || 7) as Weekday
}

function monday(date: LocalDate): LocalDate {
  return addDays(date, 1 - weekday(date))
}

export function isoWeek(date: LocalDate): { year: number; week: number; start: LocalDate } {
  const start = monday(date)
  // The first Thursday of January belongs to week 1, even if Monday was in December.
  const thursday = addDays(start, 3)
  const year = thursday.slice(0, 4)
  const week = 1 + Math.floor((dayNumber(thursday) - dayNumber(year + '-01-01')) / 7)
  return { year: Number(year), week, start }
}

export function validateSchedule(schedule: Schedule): void {
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) {
    throw new TypeError('Expected a schedule')
  }
  const checkKeys = (...keys: string[]) => {
    if (Object.keys(schedule).some((key) => key !== 'kind' && !keys.includes(key))) {
      throw new TypeError('Unknown schedule property')
    }
  }
  switch (schedule.kind) {
    case 'week':
      checkKeys()
      return
    case 'days': {
      checkKeys('weekdays')
      const { weekdays } = schedule
      if (
        !Array.isArray(weekdays) ||
        !weekdays.length ||
        new Set(weekdays).size !== weekdays.length ||
        [...weekdays].some((day) => !Number.isInteger(day) || day < 1 || day > 7)
      ) {
        throw new RangeError('Expected a nonempty selection of unique weekdays from 1 to 7')
      }
      return
    }
    case 'interval':
      checkKeys('anchor', 'everyDays')
      assertDate(schedule.anchor)
      if (!Number.isSafeInteger(schedule.everyDays) || schedule.everyDays < 1) {
        throw new RangeError('Interval must be a positive whole number of days')
      }
      return
    default:
      throw new TypeError('Unknown schedule kind')
  }
}

export function validateTimeline(revisions: readonly GoalRevision[]): void {
  const ids = new Set<string>()
  for (const revision of revisions) {
    assertDate(revision.effectiveFrom)
    validateSchedule(revision.schedule)
    if (revision.state !== 'active' && revision.state !== 'archived') {
      throw new TypeError('Invalid revision state')
    }
    if (ids.has(revision.revisionId)) throw new Error('Duplicate revision ID')
    ids.add(revision.revisionId)
  }
  const ordered = [...revisions].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
  let previous: GoalRevision | undefined
  for (const revision of ordered) {
    if (previous) {
      if (revision.goalId !== previous.goalId) throw new Error('Mixed goals in revision timeline')
      if (revision.effectiveFrom === previous.effectiveFrom) {
        throw new Error('Multiple revisions effective on the same day')
      }
      if (
        (previous.schedule.kind === 'week' || revision.schedule.kind === 'week') &&
        weekday(revision.effectiveFrom) !== 1
      ) {
        throw new Error('Changes to or from a weekly schedule must start on Monday')
      }
    }
    previous = revision
  }
}

// A timeline may arrive in any sync order. Keep archived revisions visible here
// so an archive never falls back to an earlier, active schedule.
export function revisionAt(revisions: readonly GoalRevision[], date: LocalDate): GoalRevision | undefined {
  assertDate(date)
  let latest: GoalRevision | undefined
  for (const revision of revisions) {
    if (revision.effectiveFrom <= date && (!latest || latest.effectiveFrom < revision.effectiveFrom)) {
      latest = revision
    }
  }
  return latest
}

export function windowFor(
  revision: GoalRevision,
  date: LocalDate,
): { start: LocalDate; end: LocalDate } | null {
  assertDate(date)
  if (revision.state !== 'active' || date < revision.effectiveFrom) return null
  const { schedule } = revision
  switch (schedule.kind) {
    case 'week': {
      const start = monday(date)
      return { start, end: addDays(start, 7) }
    }
    case 'days':
      if (!schedule.weekdays.includes(weekday(date))) return null
      break
    case 'interval': {
      const days = dayNumber(date) - dayNumber(schedule.anchor)
      if (days < 0 || days % schedule.everyDays !== 0) return null
      break
    }
    default:
      throw new TypeError('Unknown schedule kind')
  }
  return { start: date, end: addDays(date, 1) }
}

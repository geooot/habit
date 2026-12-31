import { addDays, isoWeek } from './calendar.ts'
import type { GoalRevision, Snapshot, Change } from './types.ts'

export function nextStart(today: string, previous: GoalRevision | undefined, weekly: boolean) {
  if (!previous) return today
  const earliest = addDays(previous.effectiveFrom > today ? previous.effectiveFrom : today, 1)
  if (!weekly && previous.schedule.kind !== 'week') return earliest
  const start = isoWeek(earliest).start
  return start < earliest ? addDays(start, 7) : start
}

export function goalEdit(snapshot: Snapshot, today: string, previous: GoalRevision, weekly: boolean) {
  const prior = snapshot.revisions
    .filter((r) => r.goalId === previous.goalId && r.effectiveFrom < previous.effectiveFrom)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
  const upcoming = previous.effectiveFrom > today && !!prior
  const unused = !snapshot.entries.some((e) => e.goalId === previous.goalId)
  const replace = (unused || upcoming) && !snapshot.entries.some((e) => e.revisionId === previous.revisionId)
  const boundary = replace ? prior : previous
  const monday = !!boundary && (weekly || boundary.schedule.kind === 'week')
  const minimum = boundary
    ? nextStart(upcoming || !replace ? today : boundary.effectiveFrom, boundary, weekly)
    : undefined
  let start = previous.effectiveFrom
  if (minimum && (start < minimum || (monday && isoWeek(start).start !== start))) start = minimum
  return { minimum, start, monday, replace, upcoming, canCancel: upcoming && replace }
}

export function appearanceChanges(
  previous: GoalRevision,
  next: Partial<Pick<GoalRevision, 'title' | 'emoji' | 'preferredTime'>>,
): Change[] {
  const patch: Partial<Pick<GoalRevision, 'title' | 'emoji' | 'preferredTime'>> = {}
  for (const key of ['title', 'emoji', 'preferredTime'] as const) {
    if (next[key] !== undefined && next[key] !== previous[key]) patch[key] = next[key]
  }
  return Object.keys(patch).length ? [{ kind: 'appearance', goalId: previous.goalId, patch }] : []
}

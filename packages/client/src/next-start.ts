import { addDays, isoWeek, type GoalRevision } from '@habit/domain'

export function nextStart(today: string, previous: GoalRevision | undefined, weekly: boolean) {
  if (!previous) return today
  const earliest = addDays(previous.effectiveFrom > today ? previous.effectiveFrom : today, 1)
  if (!weekly && previous.schedule.kind !== 'week') return earliest
  const start = isoWeek(earliest).start
  return start < earliest ? addDays(start, 7) : start
}

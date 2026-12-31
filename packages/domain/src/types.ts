export type Schedule =
  | { kind: 'days'; weekdays: Weekday[] }
  | { kind: 'interval'; anchor: LocalDate; everyDays: number }
  | { kind: 'week' }

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7 // Monday through Sunday
export type LocalDate = string // validated YYYY-MM-DD

export type Metric = {
  metricId: string
  label: string
  archivedAt?: string
  valueType: 'number' | 'boolean' | 'text' | 'choice' | 'date' | 'time'
  unit?: string
  choices?: { id: string; label: string }[]
}

export type Field = {
  fieldId: string
  metricId: string
  label: string
  required: boolean
  min?: number
  max?: number
  step?: number
  displayUnit?: string
}
export type Group = { groupId: string; label: string; minRows: number; fields: Field[] }

export type Measure =
  | { op: 'entries' }
  | { op: 'rows'; groupId: string }
  | { op: 'present'; fieldId: string }
  | { op: 'sum' | 'mean' | 'min' | 'max' | 'latest'; fieldId: string }

export type Test =
  | { op: 'atLeast' | 'atMost'; value: number }
  | { op: 'between'; low: number; high: number }
  | { op: 'equals'; value: string | number | boolean }

export type Item = {
  itemId: string
  label: string
  fields: Field[]
  groups: Group[]
  mode: 'events' | 'onePerWindow'
  target: { measure: Measure; test: Test; requireConfirmation: boolean }
}

export type Values = Record<string, string | number | boolean> // field ID → typed value
export type Entry = {
  entryId: string
  accountId: string
  goalId: string
  revisionId: string
  itemId: string
  windowStart: LocalDate
  activityDate: LocalDate
  occurredAt?: string
  recordedAt: string
  values: Values
  rows: Record<string, { rowId: string; values: Values }[]> // group ID → ordered rows
  confirmed: boolean
  origin?: { sourceId: string; externalKey: string }
}

export type GoalRevision = {
  goalId: string
  revisionId: string
  effectiveFrom: LocalDate
  state: 'active' | 'archived'
  title: string
  emoji?: string
  preferredTime?: string
  schedule: Schedule
  items: Item[]
}

export type Snapshot = {
  accountId: string
  timeZone: string
  metrics: readonly Metric[]
  revisions: readonly GoalRevision[]
  entries: readonly Entry[]
  retractedIds: readonly string[]
  // When an offline replacement becomes a dated revision, later operations
  // from its author still reference the original ID.
  splitFrom?: Readonly<Record<string, string>>
}

export type Change =
  | { kind: 'metric'; metric: Metric }
  | { kind: 'revision'; revision: GoalRevision }
  | {
      kind: 'appearance'
      goalId: string
      patch: Partial<Pick<GoalRevision, 'title' | 'emoji' | 'preferredTime'>>
    }
  | { kind: 'edit'; revision: GoalRevision; previousId: string; today: LocalDate; replace: boolean }
  | { kind: 'cancel'; goalId: string; revisionId: string; today: LocalDate }
  | { kind: 'log'; entry: Entry }
  | { kind: 'correct'; previous: Entry; entry: Entry }
  | { kind: 'retract'; previous: Entry }

export type Task = {
  goalId: string
  revisionId: string
  itemId: string
  title: string
  label: string
  emoji: string
  windowStart: LocalDate
  score: number
  settled: boolean
  actual: Values[string] | null
  target: number | null
  entries: Entry[]
}
export type DayView = {
  daily: Task[]
  weekly: Task[]
  dailyScore: number | null
  weeklyScore: number | null
}

# 01 · Data model

**Draft for review.** A goal describes an intention. A task is what the calendar asks for during a particular day or period. An entry records what actually happened. The phone, CLI and MCP server should all be able to answer “what’s left today?” from their local copy of those facts.

## Goal builder

**Choose when a task is due, what to record, and what counts as success.** These are independent choices. A saved entry can contain several metrics, and the goal can use just one of them to determine completion.

1. **Schedule** the goal on selected days, at an interval or across a week.
2. **Name the task.** Choose an emoji or keep the default 🎯. Start with a single item named after the goal. Add independently completable items when needed. Each inherits the schedule.
3. **Add fields.** Pick existing metrics or create new ones with a name, value type and optional unit, then set field constraints. Mark fields required or optional. Group fields into repeatable rows for things like sets, intervals or practice attempts.
4. **Choose a target per item.** Count entries, count rows, record any value, or compare an aggregate against a target. Extra metrics remain available for history and charts. Choose between logging multiple events and maintaining one editable reading per window.
5. **Preview** an empty window, a sample log, credit earned and the next due dates. Save an immutable revision. Simple checks can skip field setup entirely.

Templates prefill the same builder. Users can duplicate a template, remove fields or select another metric as the target. No template name participates in validation, scoring or sync.

## How the example goals fit

| Goal | Schedule | Data per entry | Target per item |
| --- | --- | --- | --- |
| Shower or make bed | Daily, separate goals | No required fields | At least 1 entry |
| Brush teeth | Daily | One tap per brushing | At least 2 entries |
| Laundry | Every 14 days from a chosen anchor | One check | At least 1 entry |
| Groceries | Sundays | One check | At least 1 entry |
| Cardio | Weekly | Duration, optional distance and effort | Sum of duration ≥ 120 min |
| Full body | Weekly | One item per exercise, [repeatable sets](#worked-examples) | At least 2 entries for each item |
| Calories | Daily | One editable total in kcal | Confirm latest total ≤ chosen limit |
| Weigh in | Wednesday mornings | Body weight | Any recorded weight |
| Read | Weekly | Pages, book title, focus rating | Sum of pages ≥ 100 |
| Piano | Daily | Repeat attempts with tempo, piece and accuracy | Maximum tempo ≥ 90 bpm |

Morning is a hint. A late Wednesday weigh-in still counts. The user chooses targets and units. A `pages` metric or a custom `bpm` unit needs no database migration.

Generate tasks even when there are no entries. Store goal definitions and entries. Derive due lists, scores, rings and time series locally from the same records on every client.

## Records and ownership

Every synced domain record belongs to one account. Use client-generated UUIDs for new objects so an offline write needs no round trip. Use ISO local dates for calendar keys, UTC instants for actual times and IANA time zone names for conversion. The notation below describes the logical model, leaving database layout open.

| Record | Key | Fields and rules |
| --- | --- | --- |
| Account | accountId | Anonymous owner of one private dataset. No email or profile required. |
| Calendar | accountId | Home time zone and unit preferences. Propose device zone at setup and ISO weeks starting Monday. |
| Goal | goalId | Account owner, createdAt. Stable across renames, schedule changes and archival. |
| GoalRevision | revisionId | goalId, effectiveFrom, title, emoji, schedule, ordered items, optional preferred time, state (active or archived). Immutable snapshot. |
| Metric | metricId | Reusable definition with stable value type and canonical unit, label and optional archivedAt. |
| Entry | entryId | One logged action or observation, detailed below. |
| Device | deviceId | Account ID, approved capabilities and optional revokedAt. Store client metadata and credential references separately from habit content. |
| Passkey | credentialId | Account owner, public credential data and lifecycle state. Multiple per account. Server only. |

The [device model](../packages/domain/src/device.ts) describes every installation, including an always-on homelab process. The same device list, approval, sync and revocation rules apply to all of them. Device membership must be verifiable without opening the habit snapshot. The client kind, screen grouping and storage implementation confer no authority.

- `sync` permits exchanging encrypted changes. A device with only this capability never receives keys for habit data. Any device can store ciphertext durably.
- `decrypt` also permits reading history. Authoring and administration require explicit additional [capabilities](04-api-auth.md#trust-and-transport).
- Losing `decrypt` requires a group key rotation. A device that only ever had `sync` has no content key to rotate away when revoked. Existing downloaded copies cannot be recalled.

Store the goal icon as a Unicode emoji string. Accept one grapheme cluster, including sequences such as 👩🏽‍💻. Fall back to 🎯 for older records without an icon. Keep the goal ID and metric history stable when the emoji changes.

A revision applies from its effective date up to the next revision, exclusive. Archive with a dated revision to stop future tasks and keep earlier logs. Schedule and target changes default to the next unopened window. For a weekly goal edited on Wednesday, the current week retains its target and the change starts next week. Keep calendar boundaries fixed for existing goals in the first release. Travel changes the displayed clock without moving past entries between days.

### Schedules

Use a small set of calendar rules. Keep **when** separate from **how much**.

```ts
type Schedule =
  | { kind: "days"; weekdays: Weekday[] }
  | { kind: "interval"; anchor: LocalDate; everyDays: number }
  | { kind: "week" }

type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7 // Monday through Sunday
type LocalDate = string // validated YYYY-MM-DD
```

- All seven weekdays means daily. Weekday sets are nonempty and unique.
- Intervals require a positive whole number. A due day is on or after the anchor and a multiple of the interval in **calendar days** from it. Missing laundry does not shift its next date.
- Day and interval tasks cover one local day. Week tasks cover one calendar week. Use half-open windows `[start, end)` and calendar addition so daylight saving changes are safe.
- A new weekly goal can start today. Use the containing week's start for its key, show it from the activation date and use the full target for that first partial week. Allow choosing next week at creation.

A task key is `(goalId, windowStart, itemId)` within an account. Resolve the governing revision for that window and retain its ID on entries. Changing schedule kinds must start on a boundary that avoids overlapping old and new windows. A task is never copied for each day it is visible.

## Metrics, fields and targets

A **metric** gives a value its meaning. A **field** places that metric on an entry form. A **target** says which observations earn credit. For example, a reading log can chart focus and minutes while using only pages for its weekly target.

```ts
type Metric = {
  metricId: string
  label: string
  valueType: "number" | "boolean" | "text" | "choice" | "date" | "time"
  unit?: string
  choices?: { id: string; label: string }[]
}

type Field = {
  fieldId: string
  metricId: string
  label: string
  required: boolean
  min?: number
  max?: number
  step?: number
  displayUnit?: string
}
type Group = { groupId: string; label: string; minRows: number; fields: Field[] }

type Measure =
  | { op: "entries" }
  | { op: "rows"; groupId: string }
  | { op: "present"; fieldId: string }
  | { op: "sum" | "mean" | "min" | "max" | "latest"; fieldId: string }

type Test =
  | { op: "atLeast" | "atMost"; value: number }
  | { op: "between"; low: number; high: number }
  | { op: "equals"; value: string | number | boolean }

type Item = {
  itemId: string
  label: string
  fields: Field[]
  groups: Group[]
  mode: "events" | "onePerWindow"
  target: { measure: Measure; test: Test; requireConfirmation: boolean }
}
```

- Use stable item IDs across edits. Field IDs are unique within the item, including groups. Never reuse an ID for a different meaning. Snapshot field labels, bounds, choice labels and display settings with each revision. Archive metrics without deleting historical definitions. Incompatible type or canonical unit changes create a new metric.
- Numbers support fractions, durations, ratings and user-defined units. Store canonical values and targets in the same unit. For known conversions use fixed precision at the boundary (e.g. minutes to seconds). Treat unknown units as opaque. Do not implicitly combine distinct units. Validate finite numbers, bounds and step. Store choice IDs, ISO dates and local clock times as strings.
- Count entries or rows against positive integer minimums. Presence works for any type and pairs with equality to true. Numeric aggregates require numeric fields. Latest supports equality for every type. Require compatible operands, ordered bounds and a reachable target. Reject missing references, such as removing the field used by a target. Offer to change the target first.
- Every field, including a repeated one, can be selected for credit or charted independently. Default charts to the current item and metric. Combine across items only on explicit selection using the same metric ID. A log earns credit for its own task only.
- Include optional difficulty (1 easy to 5 very hard) and notes on every form as standard fields with reserved IDs. A missing difficulty is unanswered. Keep the effort involved in starting a task distinct from an optional exertion rating during it.

### Entries

```ts
type Values = Record<string, string | number | boolean> // field ID → typed value
type Entry = {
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
```

Validate against the referenced revision, item and account before saving. Reject unknown fields, missing required values and too few rows. Use the selected local day for activityDate, including backfills. It must fall inside the active window. Keep recordedAt for audit and optional occurredAt for the actual time. Upload order has no effect on credit.

In events mode each new log gets its own ID. A correction keeps that ID and undo retracts just that log. In onePerWindow mode enforce one live entry per task key across clients. A replacement edits that entry. Allow confirmation only in this mode and clear it when the measured value changes. A confirmed result outside the target settles the task with zero credit and the visible result. The user can reopen it.

### Evaluation

1. Select live entries for the task. Read the target field from each entry or flatten its group's rows. Each observed row contributes once. Missing values are excluded. Zero and false are observations.
2. Count, check presence or aggregate as specified. For latest, order by activity date, then occurrence time (fall back to recording time), entry ID and row position. No samples means no credit, even for an upper bound.
3. Apply the test. A pending confirmation earns no credit. For nonnegative counts or sums with a positive minimum target, award partial credit as `min(actual / target, 1)`. Other tests score 0 or 1. Preserve uncapped values in charts.
4. Average item scores equally within a goal. The goal succeeds when every item succeeds. Settle each successful item independently. A later edit or new observation can reopen an item. Average goal scores equally within the day or week. This avoids adding minutes to pages or letting extra completions cover a different item.

### Worked examples

**Full body.** Create Squat, Row and Press as three ordinary items. Give each an entries target of two and a repeatable group labeled Sets with at least one row. Each row has required reps (whole number ≥ 1), optional exertion (1–10) and optional load. One entry with three rows gives one performance, three sets and three rep samples. Two distinct performances on the same day count twice by default. Editing a set changes the measurements without earning another performance.

Three squat entries, one row entry and two press entries yield item scores 1, ½ and 1. The weekly cell shows 5/6 credited performances. Only Row remains on the list. Adding another row performance completes the goal. For a different goal, the same form could target total reps or number of sets.

**Reading.** Define Pages as a whole number, Book as text and Focus as an optional 1–5 rating. Two entries of 35 and 40 pages earn 75% toward 100. A missing second focus rating leaves one focus sample. Add Minutes next week and switch the target to 150 minutes without rewriting past page goals.

For example, after creating the three metric definitions, the reading item can be represented entirely as data.

```ts
const reading: Item = {
  itemId: "reading",
  label: "Read",
  mode: "events",
  fields: [
    { fieldId: "p", metricId: "pages", label: "Pages", required: true, min: 1, step: 1 },
    { fieldId: "b", metricId: "book", label: "Book", required: true },
    { fieldId: "f", metricId: "focus", label: "Focus", required: false, min: 1, max: 5, step: 1 }
  ],
  groups: [],
  target: {
    measure: { op: "sum", fieldId: "p" },
    test: { op: "atLeast", value: 100 },
    requireConfirmation: false
  }
}
```

The example abbreviates IDs for readability. The same field IDs drive the web form, CLI inputs and MCP tool schema.

**Daily limit.** Choose one entry per window, a numeric Intake field, latest value at most 2,000 kcal and confirmation required. Updating 1,200 to 1,850 gives 1,850, with credit pending confirmation. The same setup works for a spending ceiling in cents.

## Calendar and task list

Use one shared projection for the week strip, expanded month, CLI and MCP. Inputs are the selected local date, today's date and a snapshot of goals and entries.

**Week strip.** Start the row with the ISO week number and weekly progress indicators. Follow it with seven dated day rings, Monday to Sunday. Select today on launch. For example, in the week starting January 4, 2027, the leading cell says **W01**. With 90 minutes of cardio and the routine above, its two indicators show 75% and 83%. Tapping W01 reveals “Cardio 90/120 min” and “Full body 5/6 · 1 row left”. For many weekly goals, show an aggregate ring and a completed count, with the breakdown one tap away. Use the ISO week-year in labels across New Year. Key windows by start date, since week numbers repeat.

**Day rings.** Only goals due that day contribute. Use the item and goal scores above. A shower and one of two brushes yield 75% if those are the only two goals. An empty day has a neutral ring, distinct from zero progress. Future dates show scheduled work without a missed status.

**Weekly progress.** A weekly goal contributes one indicator regardless of its number of items. If combining indicators, average by goal. Never add weekly goals to daily denominators. Week cells show the whole week's result, even when viewing a past day. Attribute activity and charts to the day each entry occurred.

**Selected day.** Show remaining day tasks and a “This week” group with outstanding weekly tasks, including individual exercises. A weekly action logged from Wednesday is dated Wednesday. Show completed items and confirmed over-limit results at the bottom with their outcomes. Preserve an activity history for partial logs. In closed windows, label unmet targets as missed or partial and allow backfill. A missed day does not silently roll into the next day.

**Check-off.** A simple check or +1 can save immediately with Undo and an optional difficulty action. When fields are needed, open a dedicated entry page prefilled with date, task and units. Cancel writes nothing. On save, return to the same selected date and recompute ordering. A partial log leaves the task available.

**Month and metrics.** Pull down or tap to expand the calendar into week rows with the same leading week cells and daily rings. Count a week spanning two months only once in summaries, using its start date. Goal management previews the next due dates before saving. Charts expose recorded metrics, aggregate values, target history and difficulty. Exclude missing samples from averages and distinguish unrecorded days from measured zeros.

## Storage and clients

See the [sync plan](02-sync.md) for account ownership, device approval, replication and conflict handling. Each app uses the same definition and entry API. A connector discovers user-selected field IDs and supplies ordinary entries with optional source identifiers. The domain has no provider-specific record types. These records exist in plaintext only inside authorized clients. Each client verifies and applies transactions locally. The optional storage peer stores encrypted envelopes and never enforces habit rules. The Habit server relays encrypted WebSocket pairing sessions and queues encrypted journal operations in per-device inboxes.

## Acceptance cases for the first implementation

| Scenario | Expected result |
| --- | --- |
| Add a custom humidity percentage and a text room name | Latest humidity between 40 and 60 can be targeted and charted without adding a new rule type. |
| Three piano attempts record 75, 80 and 92 bpm | Max tempo passes a 90 bpm target. Correcting 92 to 85 reopens it. |
| A boolean field is false | Presence succeeds, equality to true fails, and an absent field satisfies neither. |
| No app opens on a scheduled Sunday | Reopening Monday shows Sunday's missed groceries in history, with no duplicate Monday task. |
| Laundry anchored March 1, 2027 in Los Angeles | Due March 1, 15 and 29 despite the clock change and a missed March 15. |
| Tuesday cardio 40 minutes, Friday 80 | One weekly task reaches 120/120. Both day rings are unchanged. The next Monday starts at zero. |
| Friday January 1, 2027 | The leading cell shows 2026-W53. Monday January 4 starts 2027-W01. |
| Two squat entries of three sets each, no rows | Squats settle at 2/2. Rows remain at 0/2. The log contains six squat sets. |
| Calorie limit 2,000 and no data | No credit. Confirming 1,950 earns credit. Correcting to 2,050 and confirming settles it as over. |
| Two clients each log one brush offline, one retries | Both converge to 2/2. Undoing one specific entry on either client restores 1/2. |
| Wednesday weigh-in entered Thursday | Wednesday gets credit, Thursday does not. Reimporting the same observation leaves one point. |
| Raise weekly cardio target from 120 to 150 midweek | This week still uses 120. Next week uses 150. Old charts show the original targets. |
| Two clients correct the same weight offline | Both clients replay the same verified order. One accepted value appears in the chart. The other remains available to resolve without creating a second measurement. |

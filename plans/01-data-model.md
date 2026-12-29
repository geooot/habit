# 01 · Data model

**Draft for review.** A goal describes an intention. A task is what the calendar asks for during a particular day or period. An entry records what actually happened. The phone, CLI and MCP server should all be able to answer “what’s left today?” from their local copy of those facts.

## Model at a glance

| Concept | Example | Stored? |
| --- | --- | --- |
| Goal | Brush teeth | Stable ID |
| Goal revision | Starting Jan 4, aim for two brushes per day | Yes, keep history |
| Task | Brush teeth on Jan 6, target 2 | Derived from the schedule |
| Entry | Brushed once at 8 am, difficulty 2/5 | Yes, one per action |
| Progress | 1 of 2, still on the list | Derived from entries |
| Metric | Number of brushes per day over time | Derived, grouped by stable ID and unit |

Generate tasks **even when there are no entries**. Never pre-create an endless series of rows, sync ring percentages, or reset a counter at midnight. All clients generate the same task key from a goal and a calendar window. A local cache can always be rebuilt.

## How the example goals fit

| Goal | When | What to record | Done when |
| --- | --- | --- | --- |
| Shower | Daily | Check | At least one check |
| Brush teeth | Daily | Count, default +1 | Sum reaches 2, configurable |
| Make bed | Daily | Check | At least one check |
| Laundry | Every 14 days from a chosen first date | Check | Checked on the due date |
| Groceries | Sundays | Check | Checked on Sunday |
| Cardio | Each week | Duration per activity | Total reaches 120 minutes |
| Full body | Each week | One entry per exercise performance with sets, reps and exertion | Each [exercise](#workouts) reaches two independently |
| Calories | Daily | Daily total in kcal | Day confirmed and total at or below the chosen limit |
| Weigh in | Wednesdays, morning preferred | Weight and display unit | A measurement is recorded |

These are examples for goal creation, not built-in goal types. The user chooses the calorie limit, routine, laundry anchor and other targets. Morning is a scheduling hint. A late weigh-in still counts on Wednesday.

## Records and ownership

Every synced domain record belongs to one account. Use client-generated UUIDs for new objects so an offline write needs no round trip. Use ISO local dates for calendar keys, UTC instants for actual times and IANA time zone names for conversion. The notation below describes the logical model, leaving database layout open.

| Record | Key | Fields and rules |
| --- | --- | --- |
| Account | accountId | Anonymous owner of one private dataset. No email or profile required. |
| Calendar | accountId | Home time zone and preferred weight unit. Propose device zone at setup and ISO weeks starting Monday. |
| Goal | goalId | Account owner, createdAt. Stable across renames, schedule changes and archival. |
| GoalRevision | revisionId | goalId, effectiveFrom, title, schedule, rule, optional preferred time, state (active or archived). Immutable snapshot. |
| Exercise | exerciseId | Account owner, display name, optional archivedAt. Reuse across routines to chart history. |
| Entry | entryId | One logged action or observation, detailed below. |
| Device | deviceId | Account owner, client kind, label, credential reference, pairedAt, optional revokedAt. Server controls access. |
| Passkey | credentialId | Account owner, public credential data and lifecycle state. Multiple per account. Server only. |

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

A task key is `(goalId, windowStart, itemId?)` within an account. Resolve the governing revision for that window and retain its ID on entries. Changing schedule kinds must start on a boundary that avoids overlapping old and new windows. A task is never copied for each day it is visible.

### Rules and entries

Pair each rule with exactly one compatible payload. Reject incompatible entries at the shared validation boundary. Treat a change of measurement kind as a new goal so charts never mix unrelated values.
In the first release, workouts require weekly schedules and calorie limits require day windows. A rule with a weekly schedule accumulates across the whole week. Validate these combinations when a goal is saved.

```ts
type Rule =
  | { kind: "check" }
  | { kind: "count"; target: number }
  | { kind: "duration"; targetSeconds: number }
  | { kind: "measurement"; unit: "g" }
  | { kind: "limit"; maxKcal: number }
  | { kind: "workout"; items: RoutineItem[] }

type Entry = {
  accountId: string
  entryId: string
  goalId: string
  revisionId: string
  itemId?: string // required for exercise tasks only
  windowStart: LocalDate
  activityDate: LocalDate
  occurredAt?: string
  recordedAt: string
  difficulty?: 1 | 2 | 3 | 4 | 5
  note?: string
  source: { kind: "manual" } | { kind: "import"; connectionId: string; externalKey: string }
  payload: Payload
}

type Payload =
  | { kind: "check" }
  | { kind: "count"; amount: number }
  | { kind: "duration"; seconds: number }
  | { kind: "measurement"; grams: number }
  | { kind: "limit"; kcal: number; confirmed: boolean }
  | { kind: "workout"; sets: ExerciseSet[]; sessionId?: string }
```

`activityDate` is the intended calendar day inside the window. It defaults to the selected day, including when backfilling. `occurredAt` is optional when the time is unknown. `recordedAt` is when the user entered it. Never use upload time to assign credit. The referenced goal, revision, window and account must agree.

- Use positive integers for counts, seconds, grams and targets. Convert display units at the edges. Keep actual totals above target in metric history.
- Difficulty answers “How hard was it to get this done?” from 1 (easy) to 5 (very hard). Leave unanswered values missing. Offer it on every log, including simple checks.
- A second check still gives one completion. Count and duration entries add independently. Undo retracts the chosen entry. A correction replaces that entry's value without adding another action.
- Weight completion measures whether a value was recorded. Keep all distinct observations for the chart, including multiple readings on one day.
- Calories describe one **daily total** per task. Editing 1,200 to 1,850 leaves 1,850. Missing and explicit zero are different. An unconfirmed total shows intake and remaining allowance without awarding completion. A confirmed over-limit day is settled with a visible “over” result and zero goal credit. Reopening or updating intake requires reconfirmation.

### Workouts

A full-body goal is an ordered group of weekly tasks. **Each exercise has its own target of two performances per week.** There is no requirement to do the exercises together. A session ID can group entries in the history without affecting credit.

```ts
type RoutineItem = { itemId: string; exerciseId: string; label: string; target: number }
type ExerciseSet = { reps: number; rpe?: number; loadGrams?: number }
```

A workout revision holds a nonempty list of items. Keep item IDs stable for unchanged items. Snapshot labels for history. Use exerciseId to chart the same exercise across different goals. Adding or removing an exercise takes effect next week.

One saved performance of one exercise earns one unit, even with five sets. Require at least one set with positive whole reps, optional exertion from 1 to 10 (RPE) and optional nonnegative load. Set count is the array length. Set exertion and perceived difficulty of doing the exercise are separate questions. Editing a set preserves the entry ID. By default, two distinct performances on one day count twice.

| Weekly item | Logged performances | Remaining | Credit |
| --- | --- | --- | --- |
| Squat | Monday, Thursday, Friday | 0 | 2/2 |
| Row | Tuesday | 1 | 1/2 |
| Press | Wednesday, Saturday | 0 | 2/2 |

The routine shows 5/6 credited performances and one row remaining. The extra squat stays in history. Logging another row completes the goal. Undoing it reopens only the row.

## Calendar and task list

Use one shared projection for the week strip, expanded month, CLI and MCP. Inputs are the selected local date, today's date and a snapshot of goals and entries.

**Week strip.** Start the row with the ISO week number and weekly progress indicators. Follow it with seven dated day rings, Monday to Sunday. Select today on launch. For example, in the week starting January 4, 2027, the leading cell says **W01**. With 90 minutes of cardio and the routine above, its two indicators show 75% and 83%. Tapping W01 reveals “Cardio 90/120 min” and “Full body 5/6 · 1 row left”. For many weekly goals, show an aggregate ring and a completed count, with the breakdown one tap away. Use the ISO week-year in labels across New Year. Key windows by start date, since week numbers repeat.

**Day rings.** Only tasks due that day contribute. A check or measurement scores 0 or 1. Counts and durations score `min(actual / target, 1)`. Limits score 1 only for a confirmed total within the limit. Average the scores of the due goals with equal weight. A shower and one of two brushes yield 75% if those are the only two goals. An empty day has a neutral ring, distinct from zero progress. Future dates show scheduled work without a missed status.

**Weekly progress.** Sum capped exercise counts and divide by total required performances for a routine. A single weekly goal contributes one indicator regardless of its number of exercises. If combining indicators, average by goal. Never add weekly goals to daily denominators. Week cells show the whole week's result, even when viewing a past day. Attribute activity and charts to the day each entry occurred.

**Selected day.** Show remaining day tasks and a “This week” group with outstanding weekly tasks, including individual exercises. A weekly action logged from Wednesday is dated Wednesday. Show completed items and confirmed over-limit results at the bottom with their outcomes. Preserve an activity history for partial logs. In closed windows, label unmet targets as missed or partial and allow backfill. A missed day does not silently roll into the next day.

**Check-off.** A simple check or +1 can save immediately with Undo and an optional difficulty action. When fields are needed, open a dedicated entry page prefilled with date, task and units. Cancel writes nothing. On save, return to the same selected date and recompute ordering. A partial log leaves the task available.

**Month and metrics.** Swipe up or tap to expand the calendar into week rows with the same leading week cells and daily rings. Count a week spanning two months only once in summaries, using its start date. Goal management previews the next due dates before saving. Charts expose actual values, target history, difficulty, exercise volume and RPE. Exclude missing samples from averages and distinguish unrecorded days from measured zeros.

## Offline writes and synchronization

A fresh install creates a local account ID and device ID, so first use works offline. Save records to a durable local database and read views from it. The first authenticated registration binds the dataset to an anonymous server account. Another device can join that account through approval or a registered passkey. If it already has local data, keep the datasets separate until the user explicitly chooses an import.

| Record | Purpose |
| --- | --- |
| Mutation | Client-generated mutationId, accountId, deviceId, schemaVersion, entity type and ID, base version, operation and payload. Persist with the local change in one transaction. |
| Change | Server-assigned increasing sequence within the account, originating mutationId and accepted record version or deletion marker. |
| Replica state | Local only. Last fully applied pull cursor per account, pending mutations, rejected edits and unresolved conflicts. |
| Pairing request | Server only. Short-lived request bound to the requesting client, verification code, expiration, approval device and consumed status. |

1. Apply writes locally. Keep the same mutation ID across retries, including CLI and MCP retries with a caller-supplied idempotency key.
2. Push pending changes in dependency order. Check authenticated device membership, account ownership and domain constraints. Deduplicate by account and mutation ID. Return the original result for a repeated request.
3. Pull changes after the saved cursor. Apply a batch and advance its cursor atomically. Replay pending local changes over the accepted state without counting acknowledged entries twice. A new client starts from a consistent snapshot and its cursor.
4. Merge independent entries by ID. Two offline +1 logs make two. Duplicate boolean checks still score once. Corrections and deletions reference an entry ID and base version. Retain deletion markers to prevent resurrection by stale clients.
5. For incompatible edits to the same entry, two daily calorie totals, or concurrent changes to one goal's revision timeline, preserve the accepted version and present the other edit for resolution. Use a unique task key for the single daily total. Keep conflicting edits locally until resolved. If a schedule change invalidates an offline log, offer reassignment while retaining its original date and data. Never discard it or silently credit a different task.

Pairing requires connectivity. The new client displays a short-lived, single-use code. A trusted client enters the code, verifies the device label and approves access. Rate-limit attempts, bind redemption to the initiating client and issue separate revocable credentials. Passkeys are optional and can authorize a new device without a paired device present. Keep secrets and passkey registration data out of domain replication. Revocation blocks future server access and cannot erase offline copies. Losing all devices without an enrolled recovery method can mean losing access.

### Optional Lose It! connector

Keep manual weight and calorie logging usable without an integration. First verify available authorized access, supported operations and a stable source identifier. Treat a provider's daily calorie total as a replacement for that date and each weight observation as a distinct measurement. Deduplicate by account, connection, data type and external key. Preserve source dates and convert units once. Flag collisions with manual daily totals for review. Do not assume write-back support or store provider tokens in synced entries.

## Acceptance cases for the first implementation

| Scenario | Expected result |
| --- | --- |
| No app opens on a scheduled Sunday | Reopening Monday shows Sunday's missed groceries in history, with no duplicate Monday task. |
| Laundry anchored March 1, 2027 in Los Angeles | Due March 1, 15 and 29 despite the clock change and a missed March 15. |
| Tuesday cardio 40 minutes, Friday 80 | One weekly task reaches 120/120. Both day rings are unchanged. The next Monday starts at zero. |
| Friday January 1, 2027 | The leading cell shows 2026-W53. Monday January 4 starts 2027-W01. |
| Two squat entries of three sets each, no rows | Squats settle at 2/2. Rows remain at 0/2. The log contains six squat sets. |
| Calorie limit 2,000 and no data | No credit. Confirming 1,950 earns credit. Correcting to 2,050 and confirming settles it as over. |
| Two clients each log one brush offline, one retries | Both converge to 2/2. Undoing one specific entry on either client restores 1/2. |
| Wednesday weigh-in entered Thursday | Wednesday gets credit, Thursday does not. Reimporting the same observation leaves one point. |
| Raise weekly cardio target from 120 to 150 midweek | This week still uses 120. Next week uses 150. Old charts show the original targets. |
| Two clients correct the same weight offline | One accepted value appears in the chart. The other remains available to resolve without creating a second measurement. |

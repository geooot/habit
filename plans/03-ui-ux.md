# 03 · Mobile interaction design

[Try the prototype](habit.html) · [Data model](01-data-model.md) · [Offline behavior](02-sync.md)

**Design question.** Can I see what remains today, record it with one hand, and understand how it changed my week? Day opens on today, Goals manages future intentions, Progress shows recorded history, and Settings manages sync and account access.

The prototype uses Wednesday, June 17, 2026 as a fixed sample day. Changes live in memory and reset on reload. It runs directly as a file. The screens below describe the intended product, including behaviors beyond this prototype.

## Appearance and navigation

Dark mode pairs a near-black canvas with charcoal task groups. Keep violet for progress, selection and actions. Use native emoji for goal icons and keep the custom illustrations for tab destinations. Emoji appearance follows the device. Leave action glyphs simple and pair each illustration with text.

Float the four tabs in a translucent capsule with a highlighted rim, background blur and a violet selection that slides between tabs. Use an opaque surface when reduced transparency is requested or blur is unavailable. In standalone mode the viewport fills the device. Respect the top and side safe areas and use the larger of 12 px or the bottom inset below the capsule. Reserve scroll space for the full bar plus clearance so the last row, form buttons and Undo remain reachable.

Show the floating tabs only on Day, Goals, Progress and Settings. Goal creation, goal editing and item details each open a focused screen with a back control. Pin the primary button in a separate footer above the bottom safe area. Let the form scroll independently, with its last control fully reachable. On read-only details, offer Done. Fit the screen and open sheets to the visible viewport when the keyboard appears.

## Day

Keep the selected date visible above the tasks. A small landscape marks the top of the page. Show the current date as text even when the heading says Today. Use the existing violet brand for selection and primary actions. Reserve distinct icon shapes for actions and use color as a second cue.

| Control | Result |
| --- | --- |
| Day ring | Select that date. Preserve it through logging and tab switches. Underline today when viewing another date. |
| Week number | Show each weekly goal and its progress. The outer and inner arcs summarize two goals. For more, show one average and list the breakdown on tap. |
| Date or calendar handle | Scroll to the week or month snap point. Both views share one continuous vertical scroll area with the task list. |
| Horizontal swipe across the strip | Move one week, keeping the weekday. Month arrows provide a tap alternative for reaching other dates. |
| Month date | Collapse to that date. Keep the same Monday-first layout, with the week number at the left. |
| Today | Show at the calendar’s lower right when another day is selected or another month is visible. Return to the current day in week view. |

Day opens at the week snap point. Pull down at the top of the list to reveal the month. The sheet stays sticky while earlier and later weeks appear around the selected week. Each additional row takes 48 px of travel. Swipe up to collapse the month, then continue through the tasks in the same motion. Use proximity snapping so the task list can stop freely. Keep clipped dates out of keyboard navigation and switch directly between views with reduced motion enabled.

Use the [shared scoring rules](01-data-model.md#evaluation) everywhere. Announce progress as text for assistive technology. A day with no assignments is neutral. Future work stays visible as a preview, with logging disabled. Closed windows allow backfill using their original revision.

### Order and actions

1. **Remaining** contains unfinished day items. The label counts fully settled tasks. The ring gives partial credit, so one of two brushes advances the ring without increasing the completed count.
2. **This week** contains unfinished weekly work. A grouped goal expands into independent items. Three sets of squats earn one squat entry. Settling Squat leaves Row and Press available. Keep the user's expansion state when returning from an entry.
3. **Settled** contains finished items from both windows, with a visible outcome. A confirmed value over a ceiling is marked “Over” and earns no credit. Show an all-done message when there is no remaining work.

Tap an empty circle for a quick check or + for one event. Offer Undo immediately and retain entry-level undo in history. Tap the row for a detail page with optional difficulty and notes. A chevron opens required fields before saving. Keep controls reachable without relying on swipes or long presses.

### Entry page

Show the item, activity date, current total and relevant history. Name the action precisely, such as “Add 30 min” versus “Replace daily total”. Repeatable rows have a visible label, units and add/remove actions. Let the user copy the previous row and change just one value. Difficulty is an optional 1–5 response, separate from exertion per set.

Save in a local transaction, return to the selected date and announce what changed. Preserve scroll position when rows move. Back cancels an untouched form. Confirm before discarding edits. On validation errors, keep input and focus the first invalid field. Replacing a confirmed total clears confirmation unless the user explicitly confirms the new value.

## Goals

Tap the icon next to the goal name to open a modal bottom sheet. Choose a suggestion in one tap or enter one emoji with the device keyboard and tap Use emoji. Close, Escape and tapping the backdrop dismiss without changing the selection. Return focus to the icon. Show the selection immediately in the preview. Save it with the goal and use it across Day, Goals, entry details and Progress. Back discards an unsaved selection. Default to one check each day, so an ordinary habit needs only a name. Offer more detail progressively.

1. **Repeat** offers weekdays, an anchored interval or an entire week. Preview the next due dates and explain a partial first week.
2. **Add metric** opens a sheet for a name and type. Numbers can have a unit. Choice metrics require at least two distinct options. Text, yes/no, date and time use their corresponding input controls. Leave Use for progress off to collect an optional value in the entry history.
3. **What counts?** defaults to the number of check-ins. Choose a metric here or turn on Use for progress in its sheet. Either route updates the same selection. A numeric metric contributes its sum. Other types count entries with a value, including a “No” answer. The chosen value is required on each entry. Label each metric “Counts toward target” or “Log only”. Removing the selected metric before creation restores check-in counting.
4. **Preview** shows the goal, target, unit and schedule. For example, a weekly reading goal can sum Pages read to 100 and record Book as optional text. Logging 25 pages leaves 75, regardless of the book title.

The prototype supports daily, single-weekday and weekly schedules, counts, sums and six metric types. Newly added metrics can be edited or removed before saving. Existing targets and saved metric definitions stay fixed in this prototype. The full builder will add compatible comparisons, repeatable groups, multiple items and dated revisions as described in the [data model](01-data-model.md).

## Progress

Choose a metric and scope before drawing a chart. Show its unit, period, current value and recent source entries. Use bars for amounts per window and points for individual measurements. Leave missing values as gaps and display measured zeros explicitly. Label the in-progress period. Provide a text alternative and let a user open a source entry, correct it, and return to the same chart. Preserve historical targets across revisions.

## Settings

Keep sync and account management in the fourth tab. Surface a pending count or a problem on Day only when it needs attention.

- **Sync** distinguishes locally pending edits, encrypted changes queued on the server and signed device receipts. Show the last sync time and errors. Automatic sync checks the inbox while visible, on resume and after edits. Sync now checks the selected device for missing operations and requests a fresh receipt. A backup check waits for the storage device to acknowledge it.
- **Agent access** replaces the prompt and code form with the agent’s name, permissions and expiry after approval. Onboarding invites the user back to chat, previews up to three goals as they arrive and persists through a reload until **Continue to Habit**. In Settings, show the last sync and confirm disconnection. Keep automatic delivery in the background. Keep the setup prompt behind **Pair another agent** while access is active. A paired agent can be offline.
- **Paired devices** groups a single device list by capability. Show devices with `sync` and no `decrypt` in a “Sync only” section. Explain that they can store encrypted changes but cannot read habits. Use the same device details and revocation controls for both sections. Pair with a short-lived code and explicit approval. Compare verification text for ordinary devices. Temporary agents prove the device code automatically. Disclose full history access only when granting `decrypt`. Show when key rotation is pending after revocation and explain that downloaded copies remain.
- **Backup & recovery** shows the key and storage peer IDs, exports an encrypted file, and imports from a file or storage peer. Show the source date and counts before replacing this device. Offer the same restore paths during onboarding. Reset requires confirmation and returns to setup. Keep passkey enrollment separate.

The [prototype](habit.html) models sync, pairing, revocation and passkeys in memory. It uses a fixed sample code and never requests real credentials. Export data downloads the current sample goals and entries, including edits, as JSON. Those demo controls predate encrypted sync. Follow the [sync plan](02-sync.md) for real enrollment and recovery.

## Installation and offline states

| Situation | Experience |
| --- | --- |
| First open | Offer Create goal and Pair device. Allow offline creation without an account prompt. |
| Offline with pending edits | Keep logging available. Show a quiet “Saved on this device” status with a pending count. Never imply durable transfer before a peer confirms it. |
| Conflicting edits | Show the [automatically selected value](02-sync.md#conflict-rules) everywhere. Keep ordinary editing available and show verification failures separately. |
| Device access | Place device settings outside the main logging flow. Offer pairing, passkey enrollment, revocation and export. Keep secrets out of previews. |

## Usability checks

- At 320–430 CSS pixels, verify text scaling, light and dark themes, safe areas, keyboard reach and VoiceOver. Aim for 44-point touch areas. Keep all seven dates and the week selector usable without overlap. Offer the month view as an equivalent navigation path.
- Log the second brush, undo, then backfill yesterday. Only the intended rings change. Add 30 minutes to cardio and verify that only weekly credit changes.
- Add an exercise performance with three sets and difficulty 3. Confirm the other exercises are unchanged. Create a weekly reading goal with a custom unit and book title, then find the entry in Progress.
- Check a partial drag in both directions, a quick flick, a six-row month, and the last task above the floating tabs. Repeat with reduced motion and simulated safe areas.
- Turn off automatic sync, log an entry and check the pending count in Settings. Sync once and verify that automatic sync stays off. Pair and revoke the sample device.
- On a real installed iPhone PWA, test a suspended draft, offline cold launch, queued writes after force-quit and reconnection. The mockup does not test persistence, accounts, service workers or sync.

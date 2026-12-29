# Habit implementation plan

Start with the [data model](01-data-model.md). It defines what counts as done and what each client must retain to reproduce the same history. The [sync plan](02-sync.md) proposes a PowerSync prototype for web and Node. The library choice depends on the offline tests.

[Mobile interaction design](03-ui-ux.md) · [Try the day view and goal builder](habit.html)

## Build order

| Step | Work | Exit check |
| --- | --- | --- |
| 1. Domain | Implement the [model and examples](01-data-model.md) in a shared TypeScript package. Define runtime validators, calendar arithmetic, progress calculations and conflict handling. | Create a new metric and target without changing code. Run the same fixtures against empty, populated and corrected histories. |
| 1a. Storage prototype | Test the shared client with PowerSync, a minimal Vite app and a Node command before committing to storage. | Pass the [prototype checks](02-sync.md#prototype-exit-checks) using test identities and synthetic data. |
| 2. Local day view | Build a mobile Solid 2 app with Vite and Solid-compatible shadcn components. Start with the generic goal builder, a local transactional store and the week strip. | Install on an iPhone home screen, open in airplane mode, create a goal, log it, quit and reopen with the entry intact. |
| 3. History and management | Add the month calendar, goal editing and metric charts. | Pull down or tap the calendar control, select a past day, correct a log and see both calendar and chart update. Editing a future target preserves past results. |
| 4. Identity and sync | Add an anonymous account, device approval, optional passkeys, a durable sync service and [NixOS deployment](../nix/README.md) over Tailscale. | Pair a second device, log offline on both, reconnect in either order, then revoke one device and verify access stops. |
| 5. Agent access | Ship a CLI and a stdio MCP server using the same client package, pairing flow and offline queue. | An agent can inspect due tasks, log a workout, retry safely and see the result on the phone. |
| 6. Optional API client | Pair a standalone Lose It! client. Investigate authorized access for daily calories and weight, including units, corrections and direction of sync. | Prove a repeat import creates no duplicates before enabling it. Manual entry works independently. |

## Package boundaries

Use a pnpm workspace with TypeScript, Oxlint and Oxfmt at the root.

- `packages/domain` owns versioned records, validation, schedules, scoring and metric extraction. It takes an explicit date, time zone and data snapshot. No browser or network dependency.
- `packages/client` owns local reads, mutations, pairing and replication with storage adapters for browser and Node. A saved edit and its outgoing change commit together.
- `apps/web` owns the installable PWA, local database adapter, cached app shell and touch interactions. Keep unsynced data visible and retry on launch, foreground and reconnect. Correctness must survive a suspended app.
- `apps/server` owns authorization, write validation, durable storage and backups. Package the server and built PWA as the default flake package for the Habit module. Plan a stable HTTPS origin reachable over Tailscale for installation and passkeys. Network access alone grants no account access.
- `apps/cli` and `apps/mcp` expose the same domain operations. Give each installation its own revocable identity by default. Keep credentials outside agent prompts and tool output.
- `apps/loseit` is an optional paired client that maps provider observations onto user-selected metrics through the same API.

## First vertical slice

Create “Brush teeth” with a target of two per day. Log once from the day list and again from the detail page, see it move to the bottom, then undo one entry. Repeat across midnight while offline. This exercises scheduling, partial credit, corrections and persistence before adding workouts or accounts.

Before building the full UI, verify Solid 2 compatibility of the chosen shadcn implementation and test the installed PWA on the target iPhone. Before relying on sync for recovery, plan local export, restore and a lost-device flow.

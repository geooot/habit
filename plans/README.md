# Habit implementation plan

[Try the mobile prototype](habit.html) · [Implementation milestones](06-milestones.md) · [Homelab setup](../nix/README.md)

## Design and evidence

- [01 · Data model](01-data-model.md) defines goals, typed metrics, schedules and progress.
- [02 · Sync plan](02-sync.md) defines end-to-end encryption, client-managed keys and acceptance tests.
- [03 · Mobile interaction design](03-ui-ux.md) covers Day, Goals, Progress and Settings. The UI prototype simulates account actions and resets on reload.
- [04 · API and authentication](04-api-auth.md) specifies device approval, passkeys, authorization and writes.
- [05 · PowerSync findings](05-sync-prototype.md) documents the [isolated sync prototype](../prototypes/sync/), completed local trials and remaining checks.
- [06 · Implementation milestones](06-milestones.md) defines the build order, dependencies and acceptance criteria.

The [workspace](../README.md) now includes the offline PWA, generic goal builder and charts, encrypted WebSocket pairing and encrypted HTTPS inboxes, automatic conflict resolution, file and encrypted storage recovery, a downloadable CLI for temporary agent peers, and Nix packaging for the signaling service and an optional sync-only device. The browser delivery test covers asynchronous transfers and concurrent corrections with synthetic records. The [P2P prototype](../prototypes/p2p/README.md) remains a separate experiment. Installed iPhone and private network trials, passkeys and the Lose It! connector remain open. The milestones below describe the intended scope.

## Package boundaries

Use a pnpm workspace with TypeScript, Oxlint and Oxfmt at the root.

- `packages/domain` owns versioned records, validation, schedules, scoring and metric extraction. It takes an explicit date, time zone and data snapshot. No browser or network dependency.
- `packages/client` owns local reads, mutations, key agreement, protected storage, pairing, conflict resolution and replication for browser and Node. A saved edit and its outgoing change commit together.
- `apps/web` owns the installable PWA, local database adapter, cached app shell and touch interactions. Keep unsynced data visible and retry on launch, foreground and reconnect. Correctness must survive a suspended app.
- `apps/server` handles pairing over WSS and queues encrypted journal deltas per recipient in SQLite for asynchronous delivery over HTTPS. Keep optional identity services separate from signaling. Devices can send and receive at different times. A device granted only `sync` can also keep an encrypted backup. A homelab deployment can persist its replica as a file. Package the server and built PWA as the default flake package for the Habit module. Plan a stable HTTPS origin reachable over Tailscale for installation and passkeys. Network access alone grants no account access.
- `apps/cli` exposes the shared operations through commands and a local stdio MCP server. The web build also publishes its standalone bundle for temporary agent devices. Give each installation its own revocable identity by default. Keep credentials outside agent prompts and tool output.
- `apps/loseit` is an optional paired client that maps provider observations onto user-selected metrics through the same API.

## First vertical slice

Create “Brush teeth” with a target of two per day. Log once from the day list and again from the detail page, see it move to the bottom, then undo one entry. Repeat across midnight while offline. This exercises scheduling, partial credit, corrections and persistence before adding workouts or accounts.

Before building the full UI, verify Solid 2 compatibility of the chosen shadcn implementation and test the installed PWA on the target iPhone. Before relying on sync for recovery, test encrypted export and restore. Passkey login alone cannot decrypt history.

# 06 · Implementation milestones

The first usable release is an installed iPhone app that can log a day offline. The next release adds recovery and sync between trusted devices. Agent access and Lose It! can ship independently after that.

Follow the [package boundaries](README.md#package-boundaries), [domain examples](01-data-model.md) and [sync contract](02-sync.md). Each row names the earliest prerequisites for finishing that milestone. Keep earlier acceptance tests running as each client joins.

| Milestone | Depends on | Demonstrable result |
| --- | --- | --- |
| M0 · Workspace | Existing Nix shell | A clean checkout builds and tests |
| M1 · Generic domain | M0 | The same snapshot produces the same tasks and scores |
| M2 · Storage and sync prototype | M0 and the first M1 fixtures | A recorded backend decision based on phone, Node and recovery trials |
| M3 · Offline day | M1, M2 selection | Two brushes and an undo survive a cold start |
| M4 · Goals, metrics and history | M3 | A user can build, chart and revise a goal offline |
| M5 · Identity and durable sync | M2 selection, M3 | Two approved installations resolve conflicting edits automatically |
| M6 · Homelab and recovery | M4, M5 | A private installation survives upgrades and a restore drill |
| M7 · CLI and MCP | M5 | Either client can log offline and safely retry |
| M8 · Independent Lose It! client | M5 and the M1 metric definitions | Replaying an import preserves one observation per source key |

M4 and M5 can proceed in parallel. Run M5 and client integration tests against an isolated deployment. Require M6 before using the homelab for real data. M8 can reuse M2's fake provider without waiting for M7 or live provider access.

## M0 · Bootstrap the pnpm monorepo

Use `nix develop` for Node and pnpm. Add a lockfile, shared TypeScript configuration, Oxlint, Oxfmt and root commands for formatting checks, lint, type checking, tests and builds. Start with `packages/domain` and `packages/client`. Add apps as they acquire runnable behavior.

**Accept** when a fresh checkout installs with `pnpm install --frozen-lockfile`, runs all checks and builds a client importing the domain through its workspace dependency. Verify that a failing package test fails the root command. Keep `nix flake check` green.

## M1 · Derive tasks and progress from data

Start with daily entry counts, then add weekday, anchored interval and weekly windows, immutable revisions, typed metrics, repeated rows, targets and corrections. Supply the home zone, dates and snapshot explicitly. Run the [model cases](01-data-model.md#acceptance-cases-for-the-first-implementation) as shared fixtures. Reserve transport and persistence assertions for M2 and M5.

- Start empty, log two distinct brushes, replay one and retract one. Expect 0/2, 1/2, 2/2, 2/2 and 1/2. Shuffle the input records and compare projections.
- Check the March laundry dates across daylight saving time and the ISO week-year over New Year. Verify 40 + 80 minutes completes one weekly task without changing either day ring.
- Define humidity and room name entirely as data. Reject a numeric target on text and a missing required field. Distinguish absent, zero and false. Verify that three sets count as one performance and correcting the fastest piano attempt reopens its target.

## M2 · Decide how to persist and replicate

Run the [encrypted inbox exit checks](02-sync.md#prototype-exit-checks). The server persists queued updates and the latest public membership directory in SQLite. Keep the [P2P experiment](../prototypes/p2p/README.md) and [PowerSync findings](05-sync-prototype.md) for comparison.

- Pair browsers, the downloadable CLI and a storage device through the WebSocket relay. Test mismatched codes, key substitution, replay and cancellation. Verify automatic and manual HTTPS delivery, concurrent edits and undo after the pairing session closes.
- Verify that each recipient gets only missing journal operations, including after an interrupted upload. Queue edits, exit Node after the mailbox commits and restart the server before the phone opens. Test an unavailable mailbox across a CLI restart. Repeat with a sync-only backup peer and verify its separate receipt.
- Verify independent device identities, author grants, rekeying, account isolation, recovery and deterministic conflict decisions. Exercise lost acknowledgements, large histories and untrusted updates.
- Test a physical iPhone on the tailnet and mobile data. Check WebSocket interruptions during pairing, then switch apps, force-quit, relaunch offline and receive queued work over HTTPS after a service worker update. Check Solid 2 and the selected shadcn components on device.
- Record versions, failure behavior, storage and network costs and backup procedures. Select production libraries only after these tests. No Postgres provisioning is required for this path.

## M3 · Install and use the day view offline

Build `apps/web` with Solid 2, Vite, the tested components and the selected local adapter. Cache the shell and required storage assets. Follow the [mobile interaction design](03-ui-ux.md). Start with local IDs, a count-goal builder, the week strip, day list, detail view, Undo and visible pending state.

1. Load once over HTTPS, install on the target iPhone, enable airplane mode and launch from the home screen. Create Brush teeth at two per day.
2. Log once from the list and once from detail. Check half progress, then completion at the bottom. Undo the second entry. Force-quit and reopen offline. Expect 1/2 and the pending edit history.
3. Cross local midnight offline. Verify today starts at 0/2 and yesterday retains 1/2. Repeat a cold launch after a shell and store upgrade. No step may depend on background execution.

## M4 · Build goals and inspect history

Expose the generic builder, emoji sheet, typed metrics linked to “What counts?”, previews, metric reuse, multi-item forms, difficulty, notes, dated edits and archival. Add month expansion, backfill, charts and local export and restore.

- Create a weekly reading goal with pages, book and optional focus. Cancel a form and verify no entry. Save 35 and 40 pages with only one focus sample. Expect 75% and one focus point. Correct 40 to 65 from a past day and verify the week strip, month and chart agree.
- Switch next week's target to minutes. Check the old page target and samples survive. Archive the goal and verify past results remain. Pull down to expand the month, swipe up to collapse it and test the button alternative. Check that the Today control stays in the calendar. Verify the goal and entry forms hide tabs and pin their actions above the safe area. Count a week spanning months once.
- Log repeated sets for separate exercises and verify extra Squat performances cannot complete the Row item. Confirm a daily limit, change the value and verify confirmation clears. Confirm an over-limit result and expect a settled task with zero credit.
- Export an encrypted offline backup and restore it with user-held recovery material into a new account after confirmation. Compare record IDs, revisions, entries, unsynced local work and projections. Exclude credentials. Reject an invalid export without altering the current store.

## M5 · Pair devices and reconcile writes

Connect the [Settings tab](03-ui-ux.md#settings) to the [API and authentication contract](04-api-auth.md). Implement anonymous registration, trusted-device approval, optional passkey enrollment and revocation in `apps/server` and the shared client. Authenticate peers and verify membership, grants, versions and domain rules on trusted clients. Keep signaling independent of the optional storage peer. Distinguish pending, received and durably stored states.

- Register a populated offline store. Pair a second installation by one-use approval, independent identity verification, client key agreement and encrypted history transfer. Reject expired, replayed and wrong-device codes. Joining a different account preserves the original unsynced store separately.
- Log a brush on each disconnected client. With automatic sync on, trigger sync by foregrounding or reconnecting. With it off, verify the pending count and use Sync now without changing the preference. In either order expect 2/2, then 1/2 after one undo. Retry a lost response and reject changed content under the same operation ID.
- Race two weight corrections. Show one chart point for the latest valid edit. Test exact ties with and without the owner and verify agreement after restart.
- Repeat M2 isolation tests. Check known peers disconnect on revocation. Verify key rotation, pending edits and the exposure window between stale offline peers. Explain that existing offline copies remain.

## M6 · Deploy and prove recovery on the homelab

Follow the [NixOS guide](../nix/README.md). Package the foreground server and built PWA as `packages.<system>.default` with `meta.mainProgram`. Exercise the existing module with the real package. Optionally run an always-online device with only `sync`, a private directory of encrypted blobs and backups. Test signaling independently. Keep secrets outside the Nix store and host routing in the homelab configuration.

- Build the package, run `nix flake check` and restart the service. Verify loopback binding on port 8787, persistent state and a stable Caddy HTTPS origin reachable only over Tailscale. An unpaired tailnet client cannot read account data.
- Install from that origin and enroll a passkey. Confirm a replacement device can sign in but cannot decrypt history until a trusted client approves it. Revoke the lost device. Separately test recovery into a new group from an encrypted file and from a storage peer using the saved key without access to the old clients.
- Upgrade with an offline phone holding pending edits. Rehearse restoring a storage peer backup without rolling back client encryption state. Restore to a clean instance and reconnect the stale phone. Verify accepted history, receipts, revocations and pending edits against the expected snapshot.

## M7 · Ship CLI, then stdio MCP

Give the CLI and its stdio MCP mode separate revocable installations and persistent Node stores by default. Reuse pairing, validation, due lists, metric discovery, logging, correction and explicit sync through `packages/client`.

Run the same scenario through each interface. Compare due tasks with the phone, log a multi-set workout offline, exit, restart and retry with the same caller key. Expect one pending performance, then one accepted performance on the phone. Check invalid input leaves no entry, credentials stay out of prompts and output, and revoking one installation leaves the other working.

## M8 · Import from Lose It! independently

Pair `apps/loseit` as an ordinary client. Keep provider credentials, mappings and cursors in that process. Use only public Habit operations. Start with fixture-based one-way imports and user-selected goal, item and field IDs.

- Replay daily calories and distinct weight readings across restart and re-pairing. Expect one unconfirmed total per source date and one point per observation ID. Preserve source dates and convert only compatible units.
- Interrupt before durable save and verify the cursor has not advanced. Retry, then change a source value. Correct the same entry once. Skip disallowed overwrites, incompatible revisions and out-of-window dates.
- Enable live import only after proving authorized access, stable keys, units and correction semantics for each supported data type. Leave write-back for a separate decision on provider support and loop prevention. Stop the client and verify manual logging and sync still work.

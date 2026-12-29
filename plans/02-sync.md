# 02 · Offline storage and sync

**First candidate for a prototype: PowerSync with self-hosted Postgres.** The main selection criterion is whether both an installed iPhone PWA and a short-lived Node CLI can save offline, exit, reopen and converge through the same Habit API. Test that before committing to a database. The extra service and browser SQLite runtime are the main costs.

## Library fit

| Option | Fit for Habit |
| --- | --- |
| PowerSync | The [web SDK](https://docs.powersync.com/client-sdks/reference/javascript-web) and [Node SDK](https://docs.powersync.com/client-sdks/reference/node) both expose local SQLite. Its [write path](https://docs.powersync.com/handling-writes/write-path/concepts) queues edits and allows our API to authorize and validate uploads. [Self-hosting](https://docs.powersync.com/maintenance-ops/self-hosting/deployment-architecture) adds deployment and backup work. |
| Dexie.js with Dexie Cloud | Attractive IndexedDB option for the phone. [Dexie Cloud](https://dexie.org/cloud) supports sync and self-hosting. Its documented [Node SDK](https://dexie.org/docs/cloud/sdk) provides REST access. We would still need to establish durable offline Node replication with equivalent behavior. |
| Pocket DB and PocketBase | [Pocket DB](https://pocket-db.axfab.net/indexes.md) targets local file storage for Node and Electron. [PocketBase realtime](https://pocketbase.io/docs/api-realtime/) delivers server events. Neither documented interface covers the complete browser and Node offline round trip. |
| PouchDB with CouchDB | Fallback if PowerSync proves too heavy. [Replication](https://pouchdb.com/guides/replication.html) handles disconnected document copies. Prototype account isolation, server-side validation and [competing revisions](https://pouchdb.com/guides/conflicts.html) before adopting it. |

## Responsibilities

- **Habit clients** use one TypeScript package for reads, validated writes, pairing and sync status. Use `@powersync/web` in the PWA and `@powersync/node` with a persistent file per installation in the CLI, MCP server and optional connector. Start from local data. Provide a sync command and distinguish “saved locally” from “accepted by server.”
- **PowerSync** handles the local upload queue, retries, download checkpoints and distribution of authorized rows. Avoid a second app-level outbox or pull cursor. Use [Sync Streams with authenticated claims](https://docs.powersync.com/sync/streams/parameters) to select the account. Ignore caller-supplied account filters for authorization.
- **Habit API** registers and pairs devices, issues short-lived sync tokens, serves the shared write endpoint and checks every operation against the [domain model](01-data-model.md). Use a stable HTTPS origin on Tailscale. Keep the database private.
- **Postgres** stores accepted records, operation receipts and conflicts. Replicate calendar settings, metrics, goals, revisions and entries. Store query keys as columns and nested fields, values and groups as versioned JSON. Use the [SDK's JSON encoding](https://docs.powersync.com/client-sdks/advanced/custom-types-arrays-and-json) at the SQLite boundary. Keep passkeys, device secrets and pairing requests out of replicated tables.

## Identity lifecycle

Start offline with local account and device IDs. On first connection register an anonymous owner, bind the dataset and issue a device credential. Local IDs alone confer no rights. When joining another account, open a separate local store and preserve any unsynced dataset until the user requests an import.

A new client requests a short-lived code. A trusted client verifies the device label and approves it. Bind redemption to the initiating client, rate-limit attempts and consume the code once. An enrolled passkey can also authorize a new installation. Use the same flow for unattended clients during setup. Retain separate revocable device credentials outside synced data and agent output.

Check revocation at each write and token renewal. An existing download token may remain usable until expiry. Test and document this interval. Revocation cannot erase prior offline copies. Without another device, passkey or backup, an anonymous account may be unrecoverable.

## One write from start to finish

1. Read the local goal revision, validate the entry and commit it in a local transaction. Carry a stable operation ID, expected record version and schema version with the queued change. Use client-generated version IDs so offline edits can reference earlier pending edits. Verify [metadata and previous-value tracking](https://docs.powersync.com/client-sdks/advanced/custom-types-arrays-and-json) in both SDKs.
2. The SDK uploader sends the next transaction to the Habit API with the device credential. Derive the owner from authentication. Validate permitted operations, references and field types. Never execute arbitrary client SQL. Process related writes atomically.
3. Store the accepted write and its receipt together. A retry with the same account, operation ID and payload returns the previous result. Reject reuse with a different payload. Let CLI and MCP callers supply an idempotency key so rerunning a command after a timeout does not log twice.
4. Acknowledge after durable acceptance. Retry network or temporary server failures. For permanent validation failures or conflicts, durably save the attempted edit and reason for review before completing the queue item. Keep unrelated writes moving. On authorization failure, pause and retain local changes for reauthorization.
5. Let the SDK reconcile accepted state. Recompute progress locally. On foreground, reconnect or explicit sync, show pending work, last successful sync and unresolved edits. Cache the PWA shell, workers and WASM for offline startup.

### Conflict rules

- Distinct event IDs accumulate. Two offline brushes count twice. Extra checks cap at one goal completion.
- For corrections and retractions, compare the expected version and retain deletion markers. Preserve both proposals when edits compete. Only the accepted value contributes until resolution. Treat repeated rows as part of the parent entry for the first release.
- Enforce a unique live entry per account and task key in one-per-window mode. Concurrent manual and imported totals require review. Never sum snapshots.
- Compare the goal timeline version when appending a revision. Keep a log that no longer fits a revised schedule available for reassignment with its original activity date.
- Resolve by submitting a new operation against the current version. Keep rejected proposals separate from credited entries.

## Lose It! as an ordinary API client

Run `apps/loseit` independently. It pairs like the CLI, reads goal definitions through the client package and submits ordinary entry writes through the same API. It has no database access, privileged account or provider-specific server endpoint. Only this program stores provider credentials, mappings and import cursors.

1. Let the user map source data to goal, item and field IDs. Check units, schedule and current revision before writing. Stop for remapping on incompatible changes. Hold out-of-window observations for review rather than assigning a different day.
2. Use a stable source ID for the linked provider account across reinstalls. Deduplicate by Habit account, source ID and external key. Namespace keys by data type. A daily total uses the source date. A weight reading uses its provider observation ID.
3. Retry a delivery with the same operation ID. For a changed source value, issue a new version-checked correction to the same entry. Keep distinct weight readings, preserve source dates and leave daily totals unconfirmed until confirmed. Flag an intervening manual edit. Advance the import cursor only after a durable save.
4. Verify authorized provider access and stable identifiers before enabling live import. Begin with one-way import. Treat write-back as a separate capability requiring support and loop prevention. Manual entry remains independent.

## Prototype exit checks

- Install the Vite build on an iPhone. After a first load, force-quit, relaunch offline, create a custom metric and log a value. Repeat after a service worker update. Verify startup, migration, local persistence and reconnect with the app suspended between writes.
- Pair a Node CLI, save offline and exit immediately. Restart with the same store. Disconnect during acknowledgement, then reconnect in both client orders. Prove no loss or double credit.
- Race two corrections, delete against an edit, and submit an invalid entry followed by a valid one. Verify recovery, visible conflict data and continued sync.
- Test two unrelated accounts and a revoked device for both uploads and downloads. Measure the stale-token window. Restore a backup into a fresh deployment and reconnect a stale client.
- Run a fake connector through the public client API. Replay one daily total, update it and collide with a manual change. Confirm one credited entry and a reviewable conflict without provider-specific server code.

Adopt PowerSync only after these checks pass. If deployment cost, iPhone durability or Node behavior fails the prototype, repeat the same tests with PouchDB before considering custom replication.

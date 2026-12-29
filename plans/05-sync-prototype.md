# 05 · PowerSync feasibility spike

**Historical plaintext experiment.** This trial predates the encrypted relay decision. The server-side checks below document the old experiment. Use synthetic fixtures only. The active path is the [P2P experiment](../prototypes/p2p/README.md). This comparison uses a different trust model. The [exit checks](02-sync.md#prototype-exit-checks) still require a physical iPhone and a deployment exercise. The [isolated spike](../prototypes/sync/) uses synthetic records and preassigned test devices. No app packages, NixOS settings or external service credentials are needed.

## Repeat locally

From the repository root, use Node 24, pnpm 12 and PostgreSQL 17 binaries. On NixOS with the repo development tools already on PATH, run the following as a regular user.

```sh
cd prototypes/sync
pnpm install --frozen-lockfile
pnpm test:offline
CHROME="$(command -v google-chrome)" nix shell nixpkgs#postgresql_17 -c pnpm test
nix shell nixpkgs#postgresql_17 -c pnpm test:expiry
nix shell nixpkgs#postgresql_17 -c pnpm test:restore
```

Set CHROME to an absolute Chrome or Chromium executable. An empty variable skips the browser cases and prints SKIP. With PostgreSQL already on PATH, omit the Nix wrapper. Run one suite at a time. The expiry test waits about 2½ minutes in real time. The main suite runs TypeScript and the production Vite build before testing.

Each invocation of [local.sh](../prototypes/sync/local.sh) creates a disposable SCRAM-protected cluster with logical replication, a source database and a separate bucket database. It starts the actual PowerSync Postgres modules, waits for the initial replication stream to activate, runs the requested command and removes the cluster on exit. The test harness constrains the upstream server's wildcard listener to loopback in its own process. Leave loopback ports 55439, 58080 and 54173 free. The launcher uses version-specific service internals. It is unsuitable for deployment.

### Try it by hand

Run `nix shell nixpkgs#postgresql_17 -c pnpm start` and open [the local build](http://127.0.0.1:54173/) in a fresh browser profile. Wait for “Offline shell ready”. Disconnect, reload, create a metric, log a value and tap Brush +1. Reopen offline and inspect the records and pending count. In a second shell in the same directory, use a new file for this run.

```sh
store="$(mktemp -d)/cli.sqlite"
node cli.ts "$store" brush 2026-12-23 3f2044ea-fe1a-4bd7-b3b7-462f70c31f5a
node cli.ts "$store" show
node cli.ts "$store" sync
```

Reconnect the browser and tap Sync, then repeat the CLI sync. Compare IDs and values, check pending is zero and inspect reviews. Sync is explicit on both clients. A local save only confirms the SQLite transaction. Even an empty queue can include rejected writes, so check the applied checkpoint and review rows. Stop the server with Ctrl-C. Discard the test profile and file before using another fresh backend. Already acknowledged rows are absent from a new empty source and can disappear during reconciliation.

## Scope and implementation

- Tested on x86-64 NixOS with Node 24.22.3, pnpm 12.9.0, PostgreSQL 17.12 and desktop Chrome 159. The lockfile selects PowerSync web 2.7.2, Node 1.4.1, common 2.5.1 and service core 1.32.4.
- [Client](../prototypes/sync/client.ts) shares schema, validation, transactions, status and sync. SQLite uses the SDK's experimental node:sqlite driver on Node and a dedicated worker with IndexedDB batch-atomic storage on web. Single tab only. The built shell precaches every output including all WASM variants, about 8 MiB uncompressed. Measure and trim on device.
- Each local mutation changes one record. The version UUID doubles as its operation ID. A create uses the entry UUID, which callers can supply for retries. Metadata carries schema and expected version. The uploader checks the SDK's tracked previous version, sends the next transaction, and completes it only after acceptance or a saved review. The explicit refresh waits for the queue to drain and an SDK checkpoint request to apply. This checkpoint API is alpha. No separate outbox or pull cursor.
- [API](../prototypes/sync/api.ts) derives the owner from a fixed device map. The [stream](../prototypes/sync/service.mjs) filters records and reviews by authenticated subject. Receipts stay in Postgres. A coarse table lock serializes the test writes. One transaction stores the outcome and receipt. The fixture supports a daily brush event, numeric metric and one reading per metric/day, with optional source identity. It omits full goals, revisions, scoring, confirmation, multi-record writes and real enrollment.

## Observations from the local runs

| Exercise | Result on December 29, 2026 |
| --- | --- |
| [Offline CLI](../prototypes/sync/offline.ts) | Separate processes created a custom metric, logged 42.5 and reopened the same file. Another process exited immediately after commit without closing SQLite. The next process saw its brush and three pending changes. |
| [Chrome restart and upgrade](../prototypes/sync/test.ts) | A new offline Chrome process on the same profile loaded the cached shell, worker and SQLite, created a metric, reading and brush, and reopened with all three queued. A second build added a nullable column. After worker activation and reload the upgraded app reopened offline and queued another brush and undo. Node later received the reading and tombstone. |
| Lost reply and reconnect | The API destroyed the socket after committing. Reopening preserved the pending write. The same operation replayed once with no duplicate, while a changed payload returned 409. Web-first and CLI-first runs each produced two live brushes on the same day. Both clients agreed on every record and version. |
| [Conflict and import cases](../prototypes/sync/cases.ts) | A synthetic connector replayed 1,200 under a stable ID and queued a correction to 1,850. A manual 1,900 won against 1,950. The losing proposal remained in reviews. Another source using a different ID for that day also went to review, leaving one live reading. A concurrent retraction beat an edit to 2,000 and kept the tombstone. An invalid numeric field was captured for review and the next valid brush synced. |
| Account boundaries | Bob downloaded no Alice records or reviews. Bob's write against Alice's ID went to his own reviews. Alice saw no Bob data. Revocation returned 401 on upload and renewal and left the local queue intact. |
| [Stale token](../prototypes/sync/expiry.ts) | With a 90-second JWT issued immediately before revocation, new stream requests downloaded a post-revocation row at 1 and 85 seconds. At 92 seconds HTTP 200 delivered no row. At 152 seconds the service returned 401. The exact cutoff between samples is unknown. Check delivered data as well as HTTP status. |
| [Local restore](../prototypes/sync/restore.ts) | Dumped the three application tables, restored into a new local cluster with fresh signing key and empty bucket storage, then reconnected a stale client with one pending brush. The SDK logged a checksum mismatch and recovered without clearing the client. Both stores ended with the same three entries and no pending uploads on the stale client. Recovery of acknowledged writes newer than the source snapshot remains untested. |

Two integration details mattered. Calling getNextCrudTransaction immediately after constructing a Node database hit an uninitialized worker pool. Await waitForReady first. A listening service could still return “No sync config available” before replication activated. The launcher waits for stream activation. The browser test also waits for controllerchange before loading new code. The service worker activates on install, which needs coordination with open tabs before any production use.

## Remaining gates

**Historical checks.** Repeat the relevant trials with opaque encrypted operations and trusted client validation. Add the [key agreement, encrypted storage and recovery checks](02-sync.md#prototype-exit-checks). The prior plaintext results cannot qualify any backend for production.

1. **Physical iPhone, unverified.** Arrange a test-only trusted HTTPS origin proxying both the shell/API and PowerSync. Replace the loopback URLs in the client and token response for that fixture. Do not expose these fixed test identities. Add to Home Screen, load once, enable airplane mode, force-quit, relaunch, save a metric and reading, suspend between writes, force-quit again and check IDs, values and queue count. Repeat across a service worker and schema update. Reconnect in each order with Node, verify both clients and exercise storage pressure. Chrome automation cannot establish WebKit durability, eviction or background behavior.
2. **Identity and operations, unverified.** Test anonymous registration, real pairing and revocation, credential storage, existing long-lived streams and device recovery. The local setup uses in-memory revocation and publicly known fixture names. Test the actual HTTPS/Tailscale path, production packaging, resource use, failure recovery and backup policy in a separate environment. No deployment or system configuration change was attempted.
3. **Domain and integration, unverified.** Test timeline conflicts, full validation, review resolution, multi-write atomicity, concurrent CLI processes and automatic foreground/reconnect behavior. The fake import uses ordinary writes with a stable ID. There is no provider access or real import cursor. Revisit the SDK's experimental features and compare the fallback in the sync plan if the remaining gates fail.

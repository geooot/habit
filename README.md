<!-- Icon adapted with AI from the public-domain Sisyphus after Ribera, Museo del Prado. https://commons.wikimedia.org/wiki/File:S%C3%ADsifo,_copia_del_original_de_Jos%C3%A9_de_Ribera_(Museo_del_Prado).jpg -->
<img src="apps/web/public/icon-192.png" width="64" height="64" alt="">

# Habit

A local-first habit tracker for daily routines and flexible weekly goals. The installable Solid 2 web app works offline. You can pair browsers and command-line clients over WebRTC. An optional always-on device can store encrypted changes for devices that come online at different times.

[Data model](plans/01-data-model.md) · [Implementation plan](plans/README.md) · [NixOS guide](nix/README.md)

## Try it locally

Use Node 24 and pnpm 12, available through `nix develop` on Linux.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Open [Habit on loopback](http://127.0.0.1:8787). This serves the production PWA and signaling together. Load once online before going offline. A physical phone needs a stable HTTPS origin. See the [private Tailscale deployment guide](nix/README.md).

Keep a [file backup](#backup-and-recovery) somewhere private. If you use a storage peer, save the owner’s recovery key outside Habit from **Settings → Backup & recovery → Recovery key**. Sync and recovery are experimental. Test a restore with synthetic data before relying on them. Passkeys remain planned.

## Try a few goals

Choose **Start fresh** on first launch. You can copy a prompt asking a trusted agent to plan and create goals you approve or choose **Skip and set up manually** to go straight to Day. Copying the prompt gives no access to your store. Use **Create goal** to set a recurring rule. Day shows the tasks due under that rule.

| Goal | How to set it up |
| --- | --- |
| Brush teeth | Every day, two check-ins. Tap + once for a half ring. Open the task to add difficulty and notes. |
| Laundry | Every few days, 14 days apart. Set the first due date under Starts on. |
| Cardio | Every week, add a numeric Minutes metric and select Use for progress. Set the minimum to 120. Watch the week indicator. |
| Strength | Every week, two check-ins. Under Track items independently add one exercise per line. Add Reps and Load as numeric metrics with Repeat in rows for each set. |
| Weigh in | Specific weekdays, Wednesday. Add Weight with a unit, select Use for progress and choose Record one reading. In Progress select Readings. |
| Calorie limit | Every day, numeric Calories, At most. Enter and confirm one total for the day. |

Items in a goal have independent progress and share a target and metric definitions. Each goal supports one repeatable group. A dated edit or archive keeps earlier rules in history. Pull down on the day list to see the month. Progress lets you open and correct individual check-ins.

## Edit a goal

Name, emoji and preferred time changes apply immediately across history. Before the first check-in, or after undoing all check-ins, you can change the rules and start date in place. Changing the schedule can affect past scores for days without entries. Once a goal has check-ins, new rules start tomorrow at the earliest, or on a Monday when switching to or from weekly tracking. Edit or cancel an upcoming change from **Goals**.

When devices reconnect, a concurrent check-in keeps its original rules if it was saved first, tied with the edit, or incompatible with the new rules. Habit schedules the edit after the protected activity. Otherwise the updated rules apply. If both devices recorded incompatible readings in the same period, Settings shows any unmatched check-ins separately. Update paired clients together so they understand the new operations.

## Pair another device

Connect both clients to the same signaling server. A desktop can use localhost while the phone uses the server's Tailscale HTTPS address. Keep using each device's original address so its browser can find the same local records and keys. Only the owner can approve new installations.

1. In a fresh second browser profile, choose **Sync or restore → Sync an existing setup**. If you already finished setup, choose **Settings → Connections → Pair a device → Join an existing account**. A profile with local edits cannot join another account.
2. On the owner device, open **Settings → Connections → Pair a device → Scan QR code** and point the camera at the joining device. Camera images stay local. You can also type the device code and choose **Review device**.
3. Check the requested access and compare the verification text on both displays. Approve on both devices only if the full text matches. The first sync starts immediately.
4. Leave **Automatic sync** on in both browsers. When Settings shows **Connected**, edits and undo sync immediately over the open WebRTC channel. You can return to Day on both devices.

When two devices edit the same record offline, Habit keeps the latest edit automatically. It compares the devices’ edit times in milliseconds. An exact tie goes to the account owner, then the lowest device ID in alphabetical order. Keep device clocks accurate. Separate check-ins still count independently, and a task that allows only one reading per window keeps one value.

If automatic sync is off, tap **Sync now** on both browsers, or choose **Listen for a connection** on one and **Sync now** on the other. The listen option also accepts a one-time connection from the CLI. When both browsers are connected, tapping **Sync now** on either device requests another exchange.

If pairing reports a signaling error behind a TLS proxy, check that both addresses reach the same process and the proxy passes WebSocket upgrades on `/signal/`. Tailscale Serve preserves the hostname and port. Leave `ORIGIN` unset to support both localhost and Tailscale. Setting it to an HTTPS origin restricts browser connections to that exact origin.

The channel verification format changed to support different addresses. Update all clients together, including any CLI or storage peer. Open the PWA online. Once an update is cached, each window refreshes on its current screen. An open goal form, check-in form or dialog delays that window's refresh until you close it. Keep site data intact. Existing pairings and keys are preserved.

Automatic sync reconnects visible browsers and checks for missed changes on launch, returning to the app and coming online. Keep both apps visible for live updates. It also checks paired sync-only devices on those events and after local edits. A last-sync time means one peer acknowledged durable storage. Other peers may still need to connect. Revocation takes effect as each device receives the new signed device list. Removing a device with read access rotates the content key. Previously downloaded copies remain readable on that device.

## Pair the CLI or a storage peer

Run each command from the checkout. Use separate private directories owned by your user. The CLI creates a missing directory with mode 0700. Keep the directory outside the repository.

```sh
pnpm habit storage --server http://127.0.0.1:8787 --label Homelab
```

On the owner device, open **Settings → Connections → Storage peers**. Pick the installation type. Open **Server and profile** to change the signaling address or create a separate profile for another account. Use an HTTPS address that the storage machine can reach. Run the generated command on that machine. Wide terminals show a QR code alongside the device code. Choose **I have a code**, scan or type the code, then compare the verification text before approving in both places. The storage setup flow rejects requests for read or edit access.

The `storage` command pairs with sync-only access and starts serving immediately. Leave it running. It uses a separate profile at `~/.local/share/habit-storage`. Run `pnpm habit storage` again to resume that profile. Use `--dir` to select a different private folder. For a managed service follow the [NixOS guide](nix/README.md). Once the peer is listening, choose **Check connection**, then **View recovery key** and save the key and full peer ID.

The storage peer and signaling server are independent processes. The server introduces peers over WebSocket. Habit transfers encrypted changes directly over WebRTC. The storage machine needs a path to the signaling server and the other devices. It can run without serving the web app.

### Named profiles and the storage daemon

Use a different name for each account. Creating a profile leaves the active selection unchanged. Switch it for subsequent commands, or use `--profile` for one command.

```sh
pnpm habit profile create personal
pnpm habit profile switch personal
pnpm habit storage pair --server https://habit.example --label Homelab
pnpm habit profile create family
pnpm habit --profile family storage pair --server https://habit.example --label Homelab
pnpm habit profile list
pnpm habit storage status
pnpm habit storage serve --all
```

`storage pair` exits after pairing. `storage serve` serves the selected peer. With `--all`, the daemon watches for newly paired profiles, even when started empty. Changing your selection leaves running listeners alone. Use `storage status` while the daemon runs to read the saved peer ID, server and last successful sync. This reads the local snapshot. In Settings, use **Sync now** beside a peer to verify a new exchange.

The selection applies to storage, regular CLI and MCP commands. Named profiles keep separate role directories under `~/.local/share/habit/profiles/NAME/`. The built-in `default` keeps the original CLI, storage and MCP paths. An explicit `--dir` selects a separate registry with its own active selection and uses that exact directory for the legacy default store. Use the same directory for pairing and serving. Protect the entire directory, including each profile’s `local.key` and `profile.blob`.

### Pair a CLI client

In a separate terminal pair a second profile with `log` access, or use `read` for read-only access.

```sh
pnpm habit pair --server http://127.0.0.1:8787 --access log --label Laptop
pnpm habit devices
pnpm habit due
```

The default profile is `~/.local/share/habit`. Use the sync-only device ID from `devices` and a simple check-in item ID from `due`. A caller key identifies one check-in on this installation. Reuse it for retries and use a fresh key for each new occurrence.

```sh
pnpm habit sync --peer DEVICE_ID
pnpm habit log --item ITEM_ID --key morning-brush-2027-01-06 --date 2027-01-06
pnpm habit sync --peer DEVICE_ID
```

Use a scheduled date for your own goal. Logging and reading work offline. The CLI supports simple check-ins and daily or weekly check-in goals. Use the web app for typed entries, repeated rows and corrections. The Lose It! client remains planned.

## Create goals with an agent

Choose **Start fresh** and copy the setup prompt to a trusted agent. It points to [the connection guide](apps/server/src/llms.ts) at `/llms.txt` on this Habit server. The guide includes the full MCP URL using `ORIGIN` when configured, otherwise the validated request host with HTTP for loopback and HTTPS elsewhere. The prompt includes the MCP URL and a temporary bearer code. Paste it only into a trusted agent because the code may remain in chat history.

1. Choose **Start fresh** or open **Settings → Connections → Agent access** on the owner browser. Habit requests a pairing code automatically.
2. Select **Copy setup prompt** and paste it into your agent. An agent that can use Streamable HTTP MCP directly can connect from the prompt. For clients requiring manual configuration, Settings also shows the endpoint and bearer token under **Manual MCP setup**. Use HTTPS or same-machine loopback. The agent must be able to reach this server.
3. Return to the same browser and approve the bottom sheet within 30 minutes of generating the code. Closing or reloading Habit preserves the code and any pending approval. The client name is self-reported. Each code authorizes one MCP session. Both the bearer code and the session header are required after initialization.
4. Agree on goals with the agent and check the results in Day. You can close Habit and keep prompting the same MCP session from your phone. Reopen Habit in the original browser to apply queued changes. Select **Disconnect** above the navigation bar or disconnect in Settings when finished. Access ends 30 minutes after approval. Disconnect, expiry or server restart discards pending work.

The agent can read goal rules and task progress (`habit_goals`, `habit_due`), create goals (`habit_create_goal`), edit goals (`habit_update_goal`) and log check-ins, readings or repeated rows (`habit_log`). Approval grants all five tools for the session. Goals support weekdays, intervals, independent items and typed fields, including time or calorie totals. The same editing rules apply as in the app. Use `cancelUpcoming: true` with the goal ID and key to cancel a scheduled change. The browser saves writes directly and syncs with paired devices as usual. Use unique keys per write and reuse them for retries.

**Trust the signaling server and the agent.** The server sees tool arguments and results in transit. It holds the routing credential and session in memory and receives no store keys. The server can hold up to eight pending calls per session. Reads wait for the browser and may time out. A write marked `queued: true` still needs to be saved. Retry with identical inputs after reconnecting to verify it. The browser stores a separate encrypted resume credential. It connects via `/signal/agent` and `/signal/agent/resume`. Route both and `/mcp` to the same process and forward the Authorization and MCP session headers. Avoid logging these headers or bodies.

### Optional persistent stdio peer

For a trusted computer with a local MCP host, you can instead pair a separate persistent device. **Edit access lets the paired device read your full history and change goals and entries.** Run this privately after building Habit. Substitute your own Habit origin.

```sh
node apps/cli/dist/main.js mcp pair --server http://127.0.0.1:8787 --access edit
```

Choose **Pair a device** in Settings. Scan the QR or enter the code, compare the verification text and approve on both devices. Keep codes out of chat. Pairing uses a separate profile at `~/.local/share/habit-mcp`. Use the same OS user and profile when launching the stdio server. Here’s an example MCP host configuration for a source build.

```json
{
  "mcpServers": {
    "habit": { "command": "node", "args": ["/absolute/path/to/habit/apps/cli/dist/main.js", "mcp", "serve"] }
  }
}
```

Keep Habit visible on the owner device with automatic sync enabled. The agent can call `habit_sync` before reading and after saving, `habit_goals` and `habit_due` to inspect rules and tasks, `habit_create_goal` and `habit_update_goal` to configure goals and `habit_log` for check-ins and measurements. Writes save locally until synced. Use one unique key per write and reuse it on retries. Review results in Day. Revoke the device in Settings to block future sync. Previously shared data stays on that device.

### CLI alternative

```sh
pnpm habit --dir "$HOME/.local/share/habit-agent" pair --server http://127.0.0.1:8787 --access edit --label Agent
pnpm habit --dir "$HOME/.local/share/habit-agent" create-goal --title "Morning walk" --repeat weekly --target 3 --key morning-walk
```

Use `daily` or `weekly` and a positive whole number of check-ins. The start date defaults to today in the account time zone. Optional flags include `--date YYYY-MM-DD` and `--emoji`. Reuse the same key for retries only. Goals save locally. To deliver them, select **Listen for a connection** in Settings, then use `devices` and `sync --peer DEVICE_ID` with the same CLI profile. Check Day in Habit.

## Backup and recovery

**Reset Habit** deletes this installation's records, unsynced changes, keys and pairings after confirmation. It returns to onboarding. It leaves other devices and saved backups alone. A reset on the owner also removes that installation's ability to approve new devices.

- **File backup** — In Settings choose **Export backup** to download an unencrypted JSON file. Anyone with the file can read it. Any device with readable history can export its own copy offline. The file includes accepted goals, revisions, metrics, check-ins, corrections and undo history, including local work. It excludes pairing credentials and recovery keys.
- **Storage backup** — Pair a [sync-only peer](#pair-the-cli-or-a-storage-peer) and run the updated CLI with `serve`. On the owner device, open **Recovery key**, save the key and full peer ID, then tap **Back up now**. Keep the Habit server address too. Existing owners need to complete this step once after updating. Subsequent syncs update the encrypted copy. Only the owner’s recovery key can unlock it.
- **Restore** — Choose **Sync or restore** on first launch, or **Import backup file** or **Import from storage peer** in Settings. JSON files need no key. Older encrypted `.habit` files require the original exporting device’s recovery key. Storage recovery needs the owner’s key, the peer ID and an online peer reachable through the same signaling server. Check the date and counts before choosing **Replace and restore**. Changes missing from that backup cannot be restored.

Restoring replaces the local installation with a new account owned by this device. It never merges accounts or grants access to the old account. Pair other installations again using fresh profiles. If you use storage recovery, save the new owner’s key. Keep the original backups until you verify the restored data.

Backups and storage transfers are limited to 32 MiB each. A peer can serve an older copy or withhold records. The last sync time shows when that peer synced and cannot guarantee all devices had delivered their edits.

## Storage and trust

- For device sync the signaling process serves static assets and exchanges session descriptions in short-lived rooms. Browser MCP uses the separate relay described above. It sees connection metadata and network candidates. WebRTC needs a direct network path. No external STUN or TURN server is configured.
- The shared client signs changes with device keys, encrypts them with AES-GCM and exchanges Yjs deltas over authenticated WebRTC channels. The owner signs membership and wraps content keys for each authorized reader. A peer with only the sync capability receives ciphertext and membership metadata. It cannot read goals, notes or values.
- IndexedDB holds encrypted records and a non-extractable local key. Code served by the app origin can use that key. The CLI stores an encrypted file and a local key side by side, so protect the whole directory and host. A sync-only profile has no habit content key even with access to both files.
- The browser uses the same signed, encrypted journal from the first edit, even if you never pair a device. Pairing grants access to the existing journal. IndexedDB appends encrypted Yjs updates and saves sync metadata separately. Older installations migrate automatically when opened.
- The browser saves one encrypted local checkpoint during idle time after 100 new operations or 1 MiB of updates. Startup loads that checkpoint and verifies later edits. Concurrent edits can trigger replay to resolve conflicts. The full journal remains available if the checkpoint is missing, damaged or invalidated by a membership change. Checkpoints stay on the device and are excluded from sync and backups. Deltas are limited to 16 MiB per exchange and the signed device list to 1 MiB. There is no automatic history compaction. This implementation has not had an independent security audit.

## Backend observability

To send OpenTelemetry metrics and traces to a collector that accepts OTLP/HTTP JSON, set the endpoint on each service. Export is off by default. For example, with a local collector running, start the server with

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 pnpm start
```

The server reports as `habit-server`. The `storage` and standalone `serve` commands report as `habit-peer`. See the [NixOS configuration](nix/README.md#opentelemetry). The server starts a fresh trace at the public boundary. Habit uses fixed route and operation labels and omits request bodies, credentials, raw URLs, peer IDs and exception messages.

The base endpoint receives `/v1/metrics` and `/v1/traces`. To export only one signal, set just `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to its full URL. With a base endpoint, set `OTEL_TRACES_EXPORTER=none` for metrics only. Metrics export every 30 seconds by default. Set `OTEL_METRIC_EXPORT_INTERVAL` in milliseconds to change it. `OTEL_SDK_DISABLED=true` disables both signals.

### Reading load and spotting anomalies

Start with five-minute windows and compare against normal traffic for the same service and route.

| Question | What to check |
| --- | --- |
| Is traffic backing up? | Plot the rate of the count in `http.server.request.duration` alongside its p95 in seconds and `http.server.active_requests`. Break out `http.route` and `http.response.status_code`. Aborted requests have `error.type=aborted`. |
| Is the process saturated? | The rate of `process.cpu.time` in seconds per second gives cores used. Compare with resident bytes in `process.memory.usage` and `nodejs.eventloop.delay.p99` in seconds per export interval. |
| Are clients being turned away? | Watch `habit.signal.upgrades` by status. 429 indicates rate limiting and 503 indicates capacity pressure. Check `habit.agent.sessions` and `habit.operation.active` for signaling rooms and outstanding agent calls. |
| Is peer work failing? | Use the count and p95 from `habit.operation.duration` by `operation` and `outcome`. Sync and recovery timing starts after connection. Idle listeners normally retry about once per minute each. A sustained jump in `habit.peer.connect.retries` can indicate signaling trouble. |

Configure alerts in your monitoring backend. As a starting point, investigate a doubling of p95 latency over baseline for ten minutes while active requests climb. On low-traffic instances, check the request count before interpreting percentiles. Signaling duration includes time waiting for another peer.

### WebSocket traffic

On `habit-server`, group by `channel` (`signaling` or `agent`). Compare the rates of `habit.websocket.messages` and `habit.websocket.bytes` by `direction` (`inbound` or `outbound`) with p95 of `habit.websocket.message.size` in bytes. If traffic spikes while `habit.websocket.connections` stays flat, check whether each connection is sending more messages or larger ones.

Counts include complete inbound messages even when Habit rejects them, and outbound messages once the local write succeeds. Bytes measure application payloads, excluding framing, ping/pong, TLS and direct WebRTC transfers. A successful write doesn't confirm receipt by the peer.

Break down `habit.websocket.errors` by `error.type`. Habit records invalid messages as `protocol` (inbound), failed writes as `delivery` (outbound) and WebSocket library errors as `socket` (direction unknown). One connection failure can cause multiple errors.

## Development

- `pnpm dev` runs Vite with hot reload. `pnpm preview` serves the built PWA alone. Use `pnpm start` for pairing.
- `pnpm check` checks formatting, lint, types, unit tests and builds. `pnpm format` applies formatting.
- `CHROME="$(command -v google-chrome)" pnpm test:offline` tests first launch, responsive layouts, mobile forms, metrics, calendar navigation, offline restarts and encrypted storage migration.
- `CHROME="$(command -v google-chrome)" pnpm test:delivery` pairs real browser and CLI processes, restarts a sync-only peer, verifies asynchronous delivery in both directions, revokes a client and checks that conflicting offline edits converge automatically in two browsers.
- `CHROME="$(command -v google-chrome)" pnpm test:peers` runs the earlier [isolated experiment](prototypes/p2p/README.md).
- `nix flake check` and `nix build` check the NixOS module and build the runtime package. The flake targets x86_64 and aarch64 Linux.

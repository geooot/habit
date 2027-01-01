# Device sync and recovery

[Pair a browser](#pair-another-device) · [Storage peers](#pair-the-cli-or-a-storage-peer) · [CLI](#pair-a-cli-client) · [Backups](#backup-and-recovery) · [Security](#storage-and-trust)

## Pair another device

Connect both clients to the same signaling server. A desktop can use localhost while the phone uses the server's Tailscale HTTPS address. Keep using each device's original address so its browser can find the same local records and keys. Only the owner can approve new installations.

1. In a fresh second browser profile, choose **Sync or restore → Sync an existing setup**. If you already finished setup, choose **Settings → Connections → Pair a device → Join an existing account**. A profile with local edits cannot join another account.
2. On the owner device, open **Settings → Connections → Pair a device → Scan QR code** and point the camera at the joining device. Camera images stay local. You can also type the device code and choose **Review device**.
3. Check the requested access and compare the verification text on both displays. Approve on both devices only if the full text matches. The first sync starts immediately.
4. Leave **Automatic sync** on. Habit checks the mailbox while open, after edits and when returning online. Once a sender has queued its changes it can close. Open the other device to pick them up.

When two devices edit the same record offline, Habit keeps the latest edit automatically. It compares the devices’ edit times in milliseconds. An exact tie goes to the account owner, then the lowest device ID in alphabetical order. Keep device clocks accurate. Separate check-ins still count independently, and a task that allows only one reading per window keeps one value.

If automatic sync is off, tap **Sync now** beside a device in **Settings → Paired devices** to receive changes and send pending edits. **Sync now** checks which journal operations the selected device still needs and requests a fresh receipt. Selecting a storage peer also waits for that peer to confirm the backup.

If pairing reports a signaling error behind a TLS proxy, check that both addresses reach the same process and the proxy passes WebSocket upgrades on `/signal/`. Tailscale Serve preserves the hostname and port. Leave `ORIGIN` unset to support both localhost and Tailscale. Setting it to an HTTPS origin restricts browser connections to that exact origin.

The server upgrades existing mailbox deliveries in place. Update the server first, then update all browsers, CLI installations and storage peers together. Existing profiles and recovery packages remain readable. After a revocation, older readers cannot open the new shared membership archive. Mailbox repair also needs the updated server and clients. Open the PWA online. Once an update is cached, each window refreshes on its current screen. An open goal form, check-in form or dialog delays that window's refresh until you close it. Keep site data intact. Existing pairings and keys are preserved.

The server commits encrypted messages in SQLite. Set `HABIT_MAILBOX_PATH` to a private writable path outside the web root. The default is `habit-mailbox.sqlite` in the server working directory. **Awaiting receipt** means a device has yet to confirm durable storage. Each device gets an ordered queue of encrypted operations. A new device receives the existing journal once. Later edits send only what the recipient is missing, accounting for changes already queued. The server retains the latest signed directory and device progress, and keeps outstanding messages for up to seven days. If a queue expires or a restored device cannot apply a delta, the sender must sync again to rebuild the missing part. A rejected delta never counts as a delivery. Keep both devices available until the receipt arrives. Background upload failures appear in sync status and retry after 5 seconds, doubling up to one minute. A CLI listener reports failures and recovery on standard error. Review the [sync design](../plans/02-sync.md) before deploying.

## Pairing connectivity

Pairing uses a short-lived WebSocket connection from each device to the Habit server. Use HTTPS and allow secure WebSockets on `/signal/`. Both devices can be behind firewalls on different networks. Keep them online together through approval and key installation. After that, each device can send and receive encrypted changes independently over HTTPS.

The joining device generates a random 16-character code. Share it privately with the owner and use it for one attempt. The server matches a hash of the code. The devices use the code and fresh session keys to [authenticate and encrypt the exchange](../plans/02-sync.md#pairing-connectivity) before sending device details. Approval still controls membership. Only devices granted read access receive a copy of the account key encrypted for their own public key.

Update the server, reopen the app online and download a fresh CLI before starting a new pairing. Older clients use an incompatible pairing protocol. Existing devices keep their memberships, keys and queued changes. If a pairing attempt expires or disconnects, check the list of devices before requesting a fresh code.

## Pair the CLI or a storage peer

Run each command from the checkout. Use separate private directories owned by your user. The CLI creates a missing directory with mode 0700. Keep the directory outside the repository.

The CLI uses Node's built-in SQLite support to hold a single-writer lock on an empty `profile.lock` file. No listening socket is required. Leave the file in place. The operating system releases the lock when the process exits, even after a crash. Stop older CLI or storage workers before opening the same profile with this version, since older versions use a different lock.

```sh
pnpm habit storage --server http://127.0.0.1:8787 --label Homelab
```

On the owner device, open **Settings → Connections → Storage peers**. Pick the installation type. Open **Server and profile** to change the signaling address or create a separate profile for another account. Use an HTTPS address that the storage machine can reach. Run the generated command on that machine. Wide terminals show a QR code alongside the device code. Choose **I have a code**, scan or type the code, then compare the verification text before approving in both places. The storage setup flow rejects requests for read or edit access.

The `storage` command pairs with sync-only access and starts serving immediately. Leave it running. It uses a separate profile at `~/.local/share/habit-storage`. Run `pnpm habit storage` again to resume that profile. Use `--dir` to select a different private folder. For a managed service follow the [NixOS guide](../nix/README.md). Once the peer is listening, choose **Check connection**, then **View recovery key** and save the key and full peer ID.

The storage peer is a separate process. After pairing it checks the same mailbox as the other devices. Recovery uses a live WebSocket relay on the Habit server.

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

The default profile is `~/.local/share/habit`. Use a simple check-in item ID from `due`. Run `sync` to refresh your local copy and queue edits. The compatibility flag `--peer DEVICE_ID` checks that member’s progress and requests a fresh receipt, even when there are no new operations. A caller key identifies one check-in on this installation. Reuse it for retries and use a fresh key for each new occurrence.

```sh
pnpm habit sync
pnpm habit log --item ITEM_ID --key morning-brush-2027-01-06 --date 2027-01-06
pnpm habit sync
```

Use a scheduled date for your own goal. Logging and reading work offline. The simple CLI flags support check-ins and daily or weekly goals. For typed entries and repeated rows, use the web app or the [structured CLI commands](agents.md). Use the web app for corrections.

## Backup and recovery

**Reset Habit** deletes this installation's records, unsynced changes, keys and pairings after confirmation. It returns to onboarding. It leaves other devices and saved backups alone. A reset on the owner also removes that installation's ability to approve new devices.

- **File backup** — In Settings choose **Export backup** to download an unencrypted JSON file. Anyone with the file can read it. Any device with readable history can export its own copy offline. The file includes accepted goals, revisions, metrics, check-ins, corrections and undo history, including local work. It excludes pairing credentials, recovery keys and unmatched offline check-ins. Copy any unmatched readings from Settings before replacing your data.
- **Storage backup** — Pair a [sync-only peer](#pair-the-cli-or-a-storage-peer) and run the updated CLI with `serve`. On the owner device, open **Recovery key**, save the key and full peer ID, then tap **Back up now**. Keep the Habit server address too. Existing owners need to complete this step once after updating. Subsequent syncs update the encrypted copy. Only the owner’s recovery key can unlock it.
- **Restore** — Choose **Sync or restore** on first launch, or **Import backup file** or **Import from storage peer** in Settings. JSON files need no key. Older encrypted `.habit` files require the original exporting device’s recovery key. Storage recovery needs the owner’s key, the peer ID and an online peer reachable through the same signaling server. Check the date and counts before choosing **Replace and restore**. Changes missing from that backup cannot be restored.

Restoring replaces the local installation with a new account owned by this device. It never merges accounts or grants access to the old account. Pair other installations again using fresh profiles. If you use storage recovery, save the new owner’s key. Keep the original backups until you verify the restored data.

Backups and storage transfers are limited to 32 MiB each. A peer can serve an older copy or withhold records. The last sync time shows when that peer synced and cannot guarantee all devices had delivered their edits.

## Storage and trust

- The relay sees the derived room ID, ephemeral public keys, message sizes and timing. The mailbox sees public membership, encrypted packages, delivery metadata and journal progress. Protect the app and CLI distribution origin, since modified client code could access local keys.
- The shared client signs changes with device keys, encrypts them with AES-GCM and uploads signed Yjs updates containing encrypted journal operations over HTTPS. The owner signs membership and wraps content keys for each authorized reader. A peer with only the sync capability receives ciphertext and membership metadata. It cannot read goals, notes or values.
- IndexedDB holds encrypted records and a non-extractable local key. Code served by the app origin can use that key. The CLI stores an encrypted file and a local key side by side, so protect the whole directory and host. A sync-only profile has no habit content key even with access to both files.
- The browser uses the same signed, encrypted journal from the first edit, even if you never pair a device. Pairing grants access to the existing journal. IndexedDB appends encrypted Yjs updates and saves sync metadata separately. Older installations migrate automatically when opened.
- The browser saves one encrypted local checkpoint during idle time after 100 new operations or 1 MiB of updates. Startup loads that checkpoint and verifies later edits. Concurrent edits can trigger replay to resolve conflicts. The full journal remains available if the checkpoint is missing, damaged or invalidated by a membership change. Checkpoints stay on the device and are excluded from sync and backups. Encoded uploads are limited to 24 MiB per update, queued payloads to 64 MiB and 8,192 packets per account and the signed device list to 4 MiB. Up to 128 unrevoked devices can be enrolled. Revoked signing records and exact historical cutoffs share one encrypted archive inside that size limit. There is no automatic history compaction. This implementation has not had an independent security audit.

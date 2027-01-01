# 02 · Offline storage and encrypted inbox sync

**Decision.** Use an end-to-end encrypted WebSocket session for device verification, identity exchange and key installation. Every paired device uses the same HTTPS mailbox on the Habit server. A sender can exit as soon as the server commits its upload. The recipient can come online later. A separate sync-only device remains useful for backups and recovery.

## How a change reaches another device

| Situation | Behavior |
| --- | --- |
| A device is offline | Persist edits locally with pending operation IDs. Retry when the browser is visible and online or the CLI next syncs. |
| Only the sender is online | Compute the missing operations for each recipient. Once SQLite commits the encrypted updates, the CLI can exit. |
| A recipient comes online | Check signed membership, drain its inbox, merge updates, persist each one and sign a receipt. The sender can collect receipts on a later sync. |
| Both devices are online | The app checks the inbox while visible and after edits. There is no standing peer connection. |
| A phone sleeps past retention | The sender must sync again to rebuild the expired queue from the phone’s last confirmed progress. Keep a trusted local or storage copy. |
| The server is unavailable | Existing installations still work locally. Transfers resume through the same server. New pairings require both clients to reach the WebSocket relay at the same time. |

## Trust boundary

- **Trusted clients** hold content keys, authenticate authors, enforce capability grants, validate changes, resolve conflicts and compute progress. An authenticated transport receipt confirms a stored replica. A client still verifies each operation before applying it.
- **Habit server** serves the PWA, introduces pairing peers, holds bounded encrypted messages and relays sealed recovery transfers. The mailbox sees the owner-signed public directory, opaque account and device IDs, public keys, grants, expiration dates, encrypted key packages, Yjs replica IDs and clocks, message sizes, timing and receipts. Changes in these clocks can reveal how many journal items were added. Device labels are blank in the directory. Goals, check-ins, notes, operation IDs, content keys and private credentials stay inside encryption or on devices.
- **Sync-only devices** use the same mailbox as other members and store ciphertext without receiving content keys. They can make a durable backup even if other devices are never online together.
- **Deployment** requires a trusted app origin and HTTPS outside loopback. A compromised app host can change the code that uses the browser's keys. A relay can delay or withhold data. Protect the SQLite directory and avoid logging bodies, room IDs or codes. This preview assumes a private deployment and has no hosted account admission service.

## Pairing connectivity

The joining device generates a fresh 96-bit secret and displays it as a 16-character base64url code. Both devices use the same [Habit server](../docs/sync.md#pairing-connectivity). They connect to `/signal/habit-pair-v2-<digest>` where the digest is base64url SHA-256 of UTF-8 `habit-pair-v2:` followed by the code. Never send the code itself to the relay, put it in logs or replace it with a short PIN. A room identifier lets an observer check guesses offline.

After the server sends `ready`, each peer sends a fresh uncompressed P-256 ECDH public key in base64url. The binding is the JSON array of protocol name `habit-pair-v2`, room ID, owner ephemeral key and joining ephemeral key, in that order. Both sides use Web Crypto HKDF-SHA-256 on the ECDH result with the UTF-8 code as salt. The info is the UTF-8 JSON array of the binding string and the sender role (`owner` or `joining`). This derives separate AES-256-GCM keys per direction. Each frame uses a 96-bit big-endian counter starting at zero in its direction, a 128-bit tag and base64url encoding. Both sides must authenticate an encrypted `ready` before exchanging identities. Ordered delivery is required. Reject an invalid frame, close the session and start with a fresh code and ephemeral keys. The clients never persist session keys.

Each direction allows one ephemeral key and 366 encrypted frames with up to 12,000 plaintext bytes each. The relay bounds frame sizes, queues, room count and lifetime. It can observe connection metadata and ephemeral keys, interrupt the exchange or refuse delivery. Authorization and key installation remain client decisions. Pairing requires an updated server and clients. The HTTPS mailbox and sealed recovery protocol remain compatible with existing profiles.

## Keys and pairing

Separate transport authentication, local storage protection and shared sync encryption. A bearer, a passkey assertion, a Tailscale identity and the short device code are never content keys.

1. **First launch.** Generate device-local storage protection offline. On enabling sync, create the first client identity and encrypted group locally. Register only public authentication material when using a hosted account. Keep private state out of server configuration, the Nix store, backups of the storage peer and agent output.
2. **Join.** A requester generates fresh device key material locally and submits a public join package. A short-lived code finds the request. The owner enters the code manually or scans the QR code. Both clients verify the encrypted session and bind both public identities, account, requested grants and fresh session to approval. The signaling service cannot supply the trusted comparison value. Abort a mismatch before sharing access. The owner authorizes the device. For a device granted `decrypt`, also send an encrypted content invitation inside the signed directory over the pairing channel. A sync-only device finishes pairing without that invitation.
3. **History.** A new member has an empty journal. The owner queues the existing encrypted operations for that member before releasing the signed directory over the pairing channel. The new device installs its keys and downloads history from the inbox. If interrupted after installation, sync the same profile again. Local credentials, pending flags and recovery keys never enter a journal update.
4. **Revocation.** An owner signs a membership change and excludes the device. Rotate content keys if the device had decryption access. Revoking a sync-only device requires transport revocation and no content key rotation. Close known sessions and revoke signaling and storage access. Keep the exact accepted envelope hashes for each past epoch, old content keys and revoked public signing records in one encrypted archive inside the signed directory. Give each current reader the archive key in its key package and include it in the sealed recovery package. Never count retired identities toward the live directory limit or allow reuse of their signing keys. Older directories with history inside individual packages remain readable. Quarantine unknown or competing membership histories. A disconnected client cannot know of a removal immediately. Before sharing new work, reconcile membership, reauthorize pending edits and protect them for the current epoch. Document the exposure window between stale peers. Previously delivered history cannot be recalled.
5. **Recovery.** [Restore a file or encrypted storage copy](../docs/sync.md#backup-and-recovery) using the recovery key for encrypted backups. Validate and replay the history before confirmation. Atomically install a fresh account, owner identity and key on this device. Preserve record identities and history. Drop old memberships, transport acknowledgements and credentials. A passkey alone cannot unlock a backup.

### Temporary device membership

A joining peer can include `durationMinutes` (a whole number from 1 to 1440) in its pairing request. Devices marked `kind: "agent"` must request a duration. The CLI defaults to 60 minutes for agents. For agents, both sides use the random 96-bit device code to authenticate the request, public keys, capabilities and encrypted session binding with role-specific HMAC-SHA-256 proofs. The owner verifies the agent before showing the review, then sends its proof on approval and waits for confirmation before saving. Keep the code private. Other peers continue comparing verification text. The owner can shorten the duration. The owner signs the resulting UTC `expiresAt` and optional agent marker in the membership directory. A device without a deadline stays paired until revoked. The marker controls display only. Capabilities govern access.

Each client and the server check expiry against their clocks. The owner processes expired memberships on startup and at the deadline through ordinary removal and key rotation. A new directory invalidates old membership at the server. Outstanding messages to or from an expired or revoked device are dropped. Collect temporary edits before the session ends. Previously accepted edits remain readable, and expiry cannot recall downloaded copies. The pairing code has a separate two-minute lifetime.

### Storage recovery API

A sync-only client running `serve` also listens in the WSS relay room `habit-recovery-v1-<deviceId>`. The [shared client](../packages/client/src/recovery.ts) exposes `serveBackup` and `recoverBackup`. This read-only transfer is independent of ordinary sync. The server relays bounded frames for this live restore. Both endpoints contribute a fresh challenge to the session binding.

The owner signs a directory containing a public recovery verifier and a JWE package protected with the owner's random 256-bit recovery key. The package holds the owner public key, account and epoch information, content keys and a dedicated signing key for backup requests. It contains no owner signing credential. Each new directory refreshes that proof key.

The peer sends the sealed package first. The requester unlocks it locally and signs a request bound to the channel, peer ID and revision. The peer checks that proof before sending the signed directory, a signed receipt and the encrypted replica in acknowledged chunks. The requester checks the directory against the recovered owner key, verifies the active storage identity, and authenticates and replays journal messages locally. No recovery key travels through signaling or to storage. A fresh client cannot prove freshness against a peer that withholds newer data.

Keep recovery separate from the inbox. A database copy of queued messages is incomplete as soon as devices acknowledge them.

## Local storage

The [web preview](../apps/web/src/storage.ts) uses a non-extractable, per-installation [Web Crypto](https://www.w3.org/TR/webcrypto/) AES-GCM key in IndexedDB. Every profile and journal write uses a fresh [96-bit IV](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) and binds its storage location as authenticated data. A single transaction replaces legacy records and installs the key. There is no plaintext fallback. Browser storage may retain remnants of prior versions. Same-origin code can invoke the key, and a full browser profile or unlocked device is outside this protection. No portable key or hardware protection is assumed.

For production, protect private protocol state, local indexes, pending changes and snapshots too. Use the OS credential store on Node where available. Document unattended startup and require a separately provisioned secret if protected storage is unavailable. Test locked devices, deleted keys and interrupted upgrades. Never silently reset a store that cannot be opened.

## One write from start to finish

1. Atomically save the protected change and pending ID. Preserve the same ID on retry. Each journal item is signed by its author and encrypted for the current account epoch.
2. Send a signed HTTPS mailbox request. The owner signing key thumbprint identifies the mailbox. Verify the owner-signed device list and require an active signing identity. A stale device refreshes its directory and upgrades its journal before uploading.
3. Drain incoming messages first. Advertise a signed Yjs state vector when preparing uploads or acknowledging a delivery. This compact list of replica IDs and clocks describes which encrypted operations the device has committed. It contains no application snapshot or local checkpoint.
4. For each active recipient, verify its signed vector. Combine it with the sender’s record of what is already queued, but only if the server still reports the same last packet for that recipient. Compute a Yjs delta against that combined progress. If neither source is available, every journal operation is potentially missing. This happens on first pairing and can also happen after loss of delivery metadata.
5. Sign the recipient, update digest and previous packet ID. Save the new packet ID and its coverage locally before posting. SQLite appends the packet only if the previous ID still matches. A lost response can be reconciled on retry. Keep pending IDs until all active destinations are covered. Two edits while the phone sleeps can be two ordered packets. An idle check sends no journal data.
6. The recipient verifies the sender, destination, membership, digest and encrypted Yjs structure, then merges and saves the update before signing a receipt for that packet. The server deletes the acknowledged packet and records the signed receipt and updated vector in one transaction. A lost receipt allows safe redelivery. Clients deduplicate operations and apply the normal journal conflict rules. A manual check can queue an empty packet to request a fresh receipt. Before confirming a tracked delivery the sender checks that the signed recipient vector covers the promised journal. If an authenticated delta fails to apply, the recipient signs a reset naming that sender and head nonce and supplies its actual vector. SQLite checks the head and atomically replaces the vector and discards that stream without issuing a receipt. A local storage failure leaves the stream intact.
7. Retain the latest signed directory and active members’ progress. Expire receipts after seven days. If the oldest outstanding packet reaches seven days, discard the dependent queue from that sender to that recipient. On its next sync the sender detects the missing packet and recomputes the delta from confirmed progress. Other recipients’ queues continue independently.

Limits are 24 MiB per encoded update, 512 KiB per encoded vector, 64 MiB or 8,192 queued packets per mailbox, 4 MiB per directory, 128 unrevoked members, 1,024 mailboxes per instance and 131,072 database pages. The initial history must fit the update limit. Journal compaction remains future work. Keep the server clock and device clocks within two minutes.

### Conflict rules

Process dependencies before their children. Resolve concurrent edits to the same record automatically. Prefer the latest signed `editedAt` in Unix milliseconds, then the account owner's device, then the lexicographically smallest verified device ID. A same-device tie uses the smallest operation ID. Use ordinal comparisons across platforms. A check-in's activity date, original recording time and delivery order do not determine which edit wins. Device clocks can be skewed.

For offline chains, compare the newest edit to that record on each branch. Unrelated work on a device cannot give its older correction priority. Keep batches atomic and validate the winning branch against its expected versions. Keep superseded operations encrypted in the journal without prompting the user. Preserve timestamps across retries and key rotation. Older operations without timestamps rank at zero. Replay existing signed manual decisions for compatibility.

- Distinct event IDs accumulate. Undo retracts one event and retains its tombstone.
- One live entry per task window is enforced after decryption. Concurrent manual and imported totals cannot add together. Treat repeated rows as part of their parent entry.
- A schedule edit can displace a log. Keep its original date in the encrypted journal. Changes to the same timeline require an expected version.
- For a [Lose It! client](04-api-auth.md#lose-it-as-an-independent-client), deduplicate source observations locally, including tombstones. Bind import rights to the approved source inside authenticated membership policy. Provider credentials, mappings and cursors stay on that client.

## Library fit

The shared client validates and merges encrypted Yjs updates, verifies signatures with jose and uses Web Crypto for local storage. The server uses Node SQLite. The [direct peer prototype](../prototypes/p2p/README.md) and [PowerSync study](05-sync-prototype.md) are historical experiments.

## Prototype exit checks

- Seed a new device with existing history. Inspect the next two uploads and verify each contains only the new operation. Pair another device mid-queue and verify each recipient receives its own missing range. Lose an upload response and retry without duplicating the packet.
- Pair over WSS with browser peer connections disabled, then close the receiver. Queue two edits, exit the sender and restart the server. Reopen the recipient, interrupt a commit and lose an acknowledgement. Verify exactly one copy of each edit and a signed receipt. Repeat with a sync-only backup.
- Install on iPhone over HTTPS. Force-quit, relaunch offline, log a value, suspend, update the shell and repeat. Restart Node immediately after a save. Verify encrypted persistence and exact-once credit in either reconnect order.
- Pair a device with only `sync`. Verify it can exchange encrypted changes with other devices, receives no content key and cannot author changes. Check that failed storage writes never acknowledge durability. Revoke it and verify connections stop.
- Pair by code and verify both identities. Test wrong-device approval, changed grants, replay, delayed welcome, missing keys and a fresh history transfer. Check that a passkey alone cannot decrypt a record.
- Use distinctive synthetic goal, date, note and provider values. Inspect signaling traffic, storage peer files, replication state, logs and backups. Verify no plaintext values or usable content keys are present. Test offline startup without a key and fail safely.
- Race corrections, singleton writes, deletion and schedule revisions. Send a malformed application change followed by a valid one. Test wrong account, duplicate, missing and reordered envelopes. Compare all clients' projections after restart.
- Revoke a client during an open channel and while another client is offline. Measure the stale membership window, check removal and rotation, then verify the removed client cannot read subsequent data. Reconnect the survivor without losing its queue.
- Restore a storage peer backup with a stale client and prove no silent rollback or key reuse. Restore an encrypted export separately without any server secrets. Test unrecoverable loss explicitly.
- Run the fake connector through the same client API. Replay one daily total, update it and collide with a manual change. Verify one credited value with no conflict prompt.

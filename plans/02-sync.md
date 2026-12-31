# 02 · Offline storage and peer-to-peer sync

**Decision.** Use direct WebRTC between trusted clients. For asynchronous delivery, keep an ordinary device online on the homelab with only the `sync` capability. We call this deployment a storage peer. Both paths exchange the same encrypted operations. The signaling service helps peers connect and never carries the habit journal. There is no required central database or global transaction counter.

**Status.** The web preview encrypts its local journal. The [P2P experiment](../prototypes/p2p/README.md) exercises Chrome and Node with synthetic records. Production enrollment, iPhone durability, access control, membership changes and deployment remain open. The [PowerSync experiment](05-sync-prototype.md) is historical evidence.

## How a change reaches another device

| Situation | Behavior |
| --- | --- |
| Both devices are active | Rendezvous over authenticated WSS, establish a [WebRTC data channel](https://webrtc.org/getting-started/peer-connections), verify identities and exchange missing records. Close signaling after connection setup. |
| The CLI runs while the phone sleeps | Commit locally, sync to the optional storage peer and wait for its durable acknowledgement. The phone catches up on foreground, even after the CLI exits. |
| Storage is disabled or unreachable | Continue working offline. Keep pending data until another peer connects. The CLI must run again if it exited before delivering its changes. A signaling server cannot deliver yesterday's update. |
| Direct connectivity fails | Retry when reachable or use a configured [TURN service](https://webrtc.org/getting-started/turn-server) for live encrypted traffic. TURN retains no offline journal. Test ICE paths over Tailscale and mobile networks. |
| Storage is lost | Reseed from verified trusted copies. A change that existed only on a lost device and a lost storage peer is unrecoverable. |

## Trust boundary

- **Trusted clients** hold content keys, authenticate authors, enforce grants, validate domain rules, resolve conflicts and compute progress. CLI, MCP and the connector use the same protocol.
- **Signaling** handles ephemeral rendezvous and WebRTC descriptions. Persist no SDP, ICE candidates, contact labels, journal or group keys. A separate optional account service can provide device login, passkeys and admission to signaling. A successful login never establishes cryptographic trust in a peer.
- **Sync-only devices** appear in the same account membership list as other devices. With `sync` alone they can receive, persist and forward ciphertext. Never include them in the group that receives decryption keys. The same transport and replication API works between any two authorized devices. Persistence is a local choice, independent of capabilities.
- **Network and deployment** use HTTPS/WSS over the tailnet and the encrypted WebRTC transport. Keep application encryption across relays and storage. IP addresses, connection times, sizes and replication metadata may be visible. Keep names, goal IDs, activity dates, notes, health data and source identifiers inside ciphertext. Avoid logging messages, codes and peer descriptions. A hostile peer can withhold data. A compromised trusted client or PWA host can expose plaintext. Protect the app origin and deployment credentials.

## Keys and pairing

Separate transport authentication, local storage protection and shared sync encryption. A bearer, a passkey assertion, a Tailscale identity and the short device code are never content keys.

1. **First launch.** Generate device-local storage protection offline. On enabling sync, create the first client identity and encrypted group locally. Register only public authentication material when using a hosted account. Keep private state out of server configuration, the Nix store, backups of the storage peer and agent output.
2. **Join.** A requester generates fresh device key material locally and submits a public join package. A short-lived code finds the request. An existing owner and requester verify the intended devices directly, using a QR exchange or the selected protocol's independently computed comparison value. Bind both public identities, deployment, account, requested grants and fresh session to that verification. The signaling service cannot supply the trusted comparison value. Abort a mismatch before sharing access. The owner authorizes the device. For a device granted `decrypt`, also send an encrypted content invitation over the live data channel. A sync-only device finishes pairing without that invitation.
3. **History.** Give an approved installation with `decrypt` a freshly encrypted, authenticated snapshot from a trusted client at a verified set of operation heads. Include the calendar, definitions, live entries, tombstones, versions, source keys, unresolved proposals, deduplication state and a membership checkpoint. Keep local credentials and pending private edits out. Verify the snapshot and merge subsequent envelopes before marking the new client current. The joining device needs explicit history transfer even when it can read new messages.
4. **Revocation.** An owner signs a membership change and excludes the device. Rotate content keys if the device had decryption access. Revoking a sync-only device requires transport revocation and no content key rotation. Close known sessions and revoke signaling and storage access. Bind a verified cutoff for each old author to the transition. Quarantine unknown or competing membership histories. A disconnected client cannot know of a removal immediately. Before sharing new work, reconcile membership, reauthorize pending edits and protect them for the current epoch. Document the exposure window between stale peers. Previously delivered history cannot be recalled.
5. **Recovery.** [Restore an encrypted file or storage copy](../docs/sync.md#backup-and-recovery) using a user-held key. Validate and replay the history before confirmation. Atomically install a fresh account, owner identity and key on this device. Preserve record identities and history. Drop old memberships, transport acknowledgements and credentials. A passkey alone cannot unlock a backup.

### Storage recovery API

A sync-only client running `serve` also listens in the WebRTC room `habit-recovery-v1-<deviceId>`. The [shared client](../packages/client/src/recovery.ts) exposes `serveBackup` and `recoverBackup`. This read-only transfer is independent of ordinary sync. The signaling service only introduces peers.

The owner signs a directory containing a public recovery verifier and a JWE package protected with the owner's random 256-bit recovery key. The package holds the owner public key, account and epoch information, content keys and a dedicated signing key for backup requests. It contains no owner signing credential. Each new directory refreshes that proof key.

The peer sends the sealed package first. The requester unlocks it locally and signs a request bound to the channel, peer ID and revision. The peer checks that proof before sending the signed directory, a signed receipt and the encrypted replica in acknowledged chunks. The requester checks the directory against the recovered owner key, verifies the active storage identity, and authenticates and replays journal messages locally. No recovery key travels through signaling or to storage. A fresh client cannot prove freshness against a peer that withholds newer data.

Evaluate a maintained implementation of [Messaging Layer Security](https://www.rfc-editor.org/rfc/rfc9420.html) for asynchronous group membership, key agreement and authenticated messages. Follow the [MLS architecture](https://www.rfc-editor.org/rfc/rfc9750.html) when separating delivery from identity verification. Selection remains open. Require supported browser and Node bindings, safe durable state transitions, a reviewed identity verification flow and recovery tests. Do not invent a handshake or derive keys from the device code.

## Local storage

The [web preview](../apps/web/src/storage.ts) uses a non-extractable, per-installation [Web Crypto](https://www.w3.org/TR/webcrypto/) AES-GCM key in IndexedDB. Every profile and journal write uses a fresh [96-bit IV](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) and binds its storage location as authenticated data. A single transaction replaces legacy records and installs the key. There is no plaintext fallback. Browser storage may retain remnants of prior versions. Same-origin code can invoke the key, and a full browser profile or unlocked device is outside this protection. No portable key or hardware protection is assumed.

For production, protect private protocol state, local indexes, pending changes and snapshots too. Use the OS credential store on Node where available. Document unattended startup and require a separately provisioned secret if protected storage is unavailable. Test locked devices, deleted keys and interrupted upgrades. Never silently reset a store that cannot be opened.

## One write from start to finish

1. Validate a change offline. Atomically persist the protected edit, random operation ID, author, signed edit time, causal dependencies and pending state. Generate IDs once, including for corrections and retries.
2. Connect on foreground, reconnect, a bounded CLI sync or explicit request. Authenticate the remote role before sharing state. Never send invitations or readable history to storage. Keep credentials independent of the signaling server's description of a peer.
3. Reconcile membership and compare state vectors. Exchange missing encrypted updates in bounded chunks. Retry after interruption by comparing vectors again. Commit verified replication state before promising durability. Distinguish saved locally, received in memory, stored on a peer and applied by a trusted client.
4. Merge the union of authenticated operations. Validate account, epoch, author, authorization, dependencies and schema locally. A vector describes transport coverage only. Defer missing dependencies, quarantine duplicate IDs with different contents and retain encrypted history. Recompute after late arrivals. Every peer with the same valid operations and membership history must derive the same result.
5. Preserve encrypted snapshots, tombstones, pending edits and deduplication information during compaction. Verify a trusted checkpoint before trusting a fresh storage replica. Never treat a stale storage snapshot as authority to discard local work.

### Conflict rules

Process dependencies before their children. Resolve concurrent edits to the same record automatically. Prefer the latest signed `editedAt` in Unix milliseconds, then the account owner's device, then the lexicographically smallest verified device ID. A same-device tie uses the smallest operation ID. Use ordinal comparisons across platforms. A check-in's activity date, original recording time and delivery order do not determine which edit wins. Device clocks can be skewed.

For offline chains, compare the newest edit to that record on each branch. Unrelated work on a device cannot give its older correction priority. Keep batches atomic and validate the winning branch against its expected versions. Keep superseded operations encrypted in the journal without prompting the user. Preserve timestamps across retries and key rotation. Older operations without timestamps rank at zero. Replay existing signed manual decisions for compatibility.

- Distinct event IDs accumulate. Undo retracts one event and retains its tombstone.
- One live entry per task window is enforced after decryption. Concurrent manual and imported totals cannot add together. Treat repeated rows as part of their parent entry.
- A schedule edit can displace a log. Keep its original date in the encrypted journal. Changes to the same timeline require an expected version.
- For a [Lose It! client](04-api-auth.md#lose-it-as-an-independent-client), deduplicate source observations locally, including tombstones. Bind import rights to the approved source inside authenticated membership policy. Provider credentials, mappings and cursors stay on that client.

## Library fit

Use [Yjs state vectors and updates](https://docs.yjs.dev/api/document-updates) as the first P2P candidate. A grow-only collection contains opaque signed and encrypted events. Retractions are events too. Domain policy determines one-per-window winners after decryption. The test uses browser WebRTC, [werift](https://github.com/shinyoshiaki/werift-webrtc) on Node and [jose](https://github.com/panva/jose) for message protection. The [blob adapter](../prototypes/p2p/src/blob.ts) reads and replaces one opaque encrypted replica per device and account. The [filesystem implementation](../prototypes/p2p/src/file.ts) syncs a private temporary file, atomically renames it and syncs the parent directory before acknowledging persistence. Use a single writer per blob. An object store can implement the same interface with atomic replacement and an appropriate concurrency policy. Evaluate durability, scale, untrusted update handling and device support before shipping. Keep PowerSync as historical comparison only.

## Prototype exit checks

- Run direct-only with storage disabled. Verify concurrent edits and undo, then close the sender before any peer is available and confirm the pending status. Repeat with storage enabled, exit Node, restart storage and catch up on the phone. Exercise a lost acknowledgement and TURN fallback.
- Install on iPhone over HTTPS. Force-quit, relaunch offline, log a value, suspend, update the shell and repeat. Restart Node immediately after a save. Verify encrypted persistence and exact-once credit in either reconnect order.
- Pair a device with only `sync`. Verify it can exchange encrypted changes with other devices, receives no content key and cannot author changes. Check that failed storage writes never acknowledge durability. Revoke it and verify connections stop.
- Pair by code and verify both identities. Test wrong-device approval, changed grants, replay, delayed welcome, missing keys and a fresh history transfer. Check that a passkey alone cannot decrypt a record.
- Use distinctive synthetic goal, date, note and provider values. Inspect signaling traffic, storage peer files, replication state, logs and backups. Verify no plaintext values or usable content keys are present. Test offline startup without a key and fail safely.
- Race corrections, singleton writes, deletion and schedule revisions. Send a malformed application change followed by a valid one. Test wrong account, duplicate, missing and reordered envelopes. Compare all clients' projections after restart.
- Revoke a client during an open channel and while another client is offline. Measure the stale membership window, check removal and rotation, then verify the removed client cannot read subsequent data. Reconnect the survivor without losing its queue.
- Restore a storage peer backup with a stale client and prove no silent rollback or key reuse. Restore an encrypted export separately without any server secrets. Test unrecoverable loss explicitly.
- Run the fake connector through the same client API. Replay one daily total, update it and collide with a manual change. Verify one credited value with no conflict prompt.

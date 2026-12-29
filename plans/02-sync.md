# 02 · Offline storage and encrypted sync

**Only trusted clients should be able to read habit data.** Each installation works offline. A self-hosted service authenticates devices, relays key agreement messages and durably orders opaque encrypted operations. PostgreSQL is optional infrastructure for the relay. Neither a database administrator nor a backup operator should need a content key.

**Status.** The web preview encrypts its local profile and journal. It has no network sync. The [earlier PowerSync trial](05-sync-prototype.md) used plaintext fixtures. Its queue and restart results are useful evidence, but it does not implement this design.

## Trust boundary

| Component | Responsibility and visibility |
| --- | --- |
| Web, CLI, MCP and connector installations | Hold their own private keys. Agree on shared encryption state. Decrypt, authenticate, check permissions and validate [domain operations](01-data-model.md) before applying them. Compute all progress and conflicts locally. |
| Habit relay | Authenticate and rate-limit accounts and devices. Handle approval, coarse grants, membership changes, receipt lookup, transaction ordering and encrypted catch-up. It sees opaque identifiers, public membership material, grant classes, ciphertext sizes, sequence numbers, network addresses and timing. |
| Storage and replicas | Persist envelopes, encrypted snapshots, public enrollment material, revocations and receipts. Protect volumes and backups separately for metadata. No habit columns or plaintext search indexes. |
| Caddy and Tailscale | Serve a stable private HTTPS origin. Require authenticated TLS for API requests, downloads, pairing and internal network hops. Never send keys or data in URLs or logs. |

Keep the home zone, units, goal names, activity dates, notes, workouts, provider identifiers, device labels, conflict details and history inside ciphertext. Account and operation IDs are random and reveal no habit identifiers. Enforce the same boundary in analytics, traces, dead letters and support bundles. A relay can still delay or withhold updates. A compromised client can disclose everything it can read. A compromised PWA host can ship hostile JavaScript on the next update. Restrict scripts, isolate the app origin and protect deployment credentials. Document that limit to users.

## Keys and pairing

Separate relay authentication, local storage protection and shared sync encryption. A bearer, a passkey assertion, a Tailscale identity and the short device code are never content keys.

1. **First launch.** Generate device-local storage protection offline. On enabling sync, create the first client identity and encrypted group locally. Register only public protocol material and authentication proofs with the service. Keep private state out of server configuration, the Nix store, backups of the relay and agent output.
2. **Join.** A requester generates fresh device key material locally and submits a public join package. A short-lived code finds the request. An existing owner and requester verify the intended devices directly, using a QR exchange or the selected protocol's independently computed comparison value. Bind both public identities, deployment, account, requested grants and fresh session to that verification. The relay cannot supply the trusted comparison value. Abort a mismatch before sharing access. The owner authorizes the new member and the relay forwards the protocol's encrypted welcome.
3. **History.** Give an approved installation a freshly encrypted, authenticated snapshot from a trusted client at a known sequence. Include the calendar, definitions, live entries, tombstones, versions, source keys, unresolved proposals, deduplication state and a membership checkpoint. Keep local credentials and pending private edits out. Verify the snapshot and replay subsequent envelopes before marking the new client current. The joining device needs explicit history transfer even when it can read new messages.
4. **Revocation.** Immediately block the device's service access. Freeze uploads under the previous group epoch and commit removal through a surviving owner. Resume writes only after remaining clients have verified the new membership and rotated encryption state. A stale client can save locally, then catch up and encrypt pending changes for the current group. Never give a removed installation the new group state. Already downloaded history and old ciphertext remain accessible with old keys.
5. **Recovery.** A passkey can restore a relay login. Reading the data also needs a trusted device or an independently protected recovery export created in advance. Start with encrypted offline exports and user-held recovery material, restored locally into a new group if all device keys are gone. No server key escrow. State the export date and possible loss of newer changes. Without a surviving device or usable export, the data is unrecoverable.

Evaluate a maintained implementation of [Messaging Layer Security](https://www.rfc-editor.org/rfc/rfc9420.html) for asynchronous group membership, key agreement and authenticated messages. Follow the [MLS architecture](https://www.rfc-editor.org/rfc/rfc9750.html) when separating delivery from identity verification. Selection remains open. Require supported browser and Node bindings, safe durable state transitions, a reviewed identity verification flow and recovery tests. Do not invent a handshake or derive keys from the device code.

## Local storage

The [web preview](../apps/web/src/storage.ts) uses a non-extractable, per-installation [Web Crypto](https://www.w3.org/TR/webcrypto/) AES-GCM key in IndexedDB. Every profile and journal write uses a fresh [96-bit IV](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) and binds its storage location as authenticated data. A single transaction replaces legacy records and installs the key. There is no plaintext fallback. Browser storage may retain remnants of prior versions. Same-origin code can invoke the key, and a full browser profile or unlocked device is outside this protection. No portable key or hardware protection is assumed.

For production, protect private protocol state, local indexes, pending changes, conflict proposals and snapshots too. Use the OS credential store on Node where available. Document unattended startup and require a separately provisioned secret if protected storage is unavailable. Test locked devices, deleted keys and interrupted upgrades. Never silently reset a store that cannot be opened.

## One write from start to finish

1. Validate an intent locally. Commit the encrypted edit, its stable operation ID and its pending status together. Use client-generated versions, including references to prior local edits. Recompute the optimistic view immediately.
2. On foreground, reconnect or explicit sync, verify membership changes and replay missing envelopes in relay order. Recheck grants. Use the protocol library to protect the whole transaction. Persist the exact outgoing bytes and updated protocol state atomically before transmission. After a crash, resume from that state. Never roll encryption state back with an old snapshot.
3. The relay binds the authenticated sender, account and current epoch. It appends the opaque envelope once and stores its receipt in the same transaction. A timeout retries the exact bytes. Resolve uncertain receipts before re-encrypting stale work. The [API contract](04-api-auth.md) separates durable delivery from client acceptance.
4. Clients verify sender membership and grants at the relevant epoch, authenticate, decrypt and validate the entire transaction in order. Apply all changes or preserve a local rejection. Commit the new protocol state, journal and checkpoint together. Pause on missing history or an unverifiable membership transition. Quarantine an invalid application operation without blocking unrelated valid edits.
5. Rebase pending local edits onto the verified sequence. Show pending, stored by relay, applied locally and needs review separately. Check for gaps, duplicate operation IDs and rollback relative to the last trusted checkpoint. A fresh device needs a trusted checkpoint from its sponsor. A receipt alone cannot prove all peers received an update.

### Conflict rules

Replay the same verified order on every client. A valid transaction at the expected version wins. Preserve stale proposals for review and use a new encrypted version-checked operation to resolve or dismiss them. Include each operation's author and historical authorization proof. Never discard a pending change on authorization failure.

- Distinct event IDs accumulate. Undo retracts one event and retains its tombstone.
- One live entry per task window is enforced after decryption. Concurrent manual and imported totals cannot add together. Treat repeated rows as part of their parent entry.
- A schedule edit can displace a log. Preserve its original date for reassignment. Changes to the same timeline require an expected version.
- For a [Lose It! client](04-api-auth.md#lose-it-as-an-independent-client), deduplicate source observations locally, including tombstones. Bind import rights to the approved source inside authenticated membership policy. Provider credentials, mappings and cursors stay on that client.

## Library fit

Prefer a library for both key agreement and replication. Test their responsibilities separately.

| Candidate | Evidence needed |
| --- | --- |
| [PowerSync](https://docs.powersync.com/client-sdks/reference/javascript-web) with Postgres | Reuse the [Node SDK](https://docs.powersync.com/client-sdks/reference/node), SDK queue and checkpoints if they support immutable encrypted envelopes, atomic local protocol state and account-filtered ordered catch-up. Measure service cost for a relay that never queries habit fields. |
| [PouchDB](https://pouchdb.com/guides/replication.html) with CouchDB | Test the same encrypted work log, account isolation, ordering, retries and competing membership updates if PowerSync proves impractical. |
| Lightweight relay with embedded storage | Compare operational simplicity on the homelab if neither library meets the contract. Reuse maintained encryption and storage libraries. Record the cost of owning ordering, replay and checkpoint logic. |

## Prototype exit checks

- Install on iPhone over HTTPS. Force-quit, relaunch offline, log a value, suspend, update the shell and repeat. Restart Node immediately after a save. Verify encrypted persistence and exact-once credit in either reconnect order.
- Pair by code and verify both identities. Test wrong-device approval, changed grants, replay, delayed welcome, missing keys and a fresh history transfer. Check that a passkey alone cannot decrypt a record.
- Use distinctive synthetic goal, date, note and provider values. Inspect requests at TLS termination, relay tables, replication state, logs and backups. Verify no plaintext values or usable content keys are present. Test offline startup without a key and fail safely.
- Race corrections, singleton writes, deletion and schedule revisions. Send a malformed application change followed by a valid one. Test wrong account, duplicate, missing and reordered envelopes. Compare all clients' projections and unresolved proposals.
- Revoke a client during an open stream and while another client is offline. Measure token expiry, check removal and rotation, then verify the removed client cannot read subsequent data. Reconnect the survivor without losing its queue.
- Restore a relay backup with a stale client and prove no silent rollback or key reuse. Restore an encrypted export separately without any server secrets. Test unrecoverable loss explicitly.
- Run the fake connector through the same client API. Replay one daily total, update it and collide with a manual change. Verify one credited value and a reviewable conflict.

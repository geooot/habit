# 04 · Habit API and authentication

**Current transport.** Devices pair over an encrypted WebSocket session and exchange [encrypted changes](02-sync.md) via HTTPS inboxes. The server has no global write order. The optional hosted identity, bearer and passkey routes below are proposals. Current mailbox requests use device signatures. Plaintext habit examples are client-side fixtures.

## Trust and transport

For deployments with the identity service, serve enrollment JSON under `/v1` on the configured [tailnet HTTPS origin](../nix/README.md). Examples omit the prefix. Require `Content-Type: application/json` on bodies, reject unknown properties and duplicate keys, and return `Cache-Control: no-store`. Exclude API traffic from service worker caches. Allow only the configured web origin, reject foreign Origin headers and use no ambient cookie authentication. Native clients may omit Origin. Never forward credentials on redirects.

A device creates a random UUID and a 32-byte cryptographically random secret before enrollment. Persist both before sending anything. Never reuse a device ID across enrollment attempts, except to retry the same request. Enforce uniqueness across enrollment routes, including revoked identities. The API credential is `Authorization: Bearer <deviceId>.<base64url-secret>`. Store only a verifier of the secret on the server and compare in constant time. A device ID, account ID, network location or user code alone grants no access. Look up the active device, account and capabilities on **every** protected request, including retries. Serialize revocation with the final authorization check at write commit, enrollment and token issuance.

| Capability | Authority |
| --- | --- |
| `sync` | Send and receive encrypted updates, including changes authored by other devices. |
| `decrypt` | Receive content keys and read the account’s calendar, metrics, goals, entries and history. |
| `entries` | Create, correct, confirm and retract entries. |
| `goals` | Create or edit metrics and append goal revisions, including archival. |
| `manage` | Inspect and revoke devices, approve pairing and manage passkeys. |
| `import` | Create unconfirmed sourced entries and correct untouched entries for one approved source ID. |

Every installation uses the same [Device record](../packages/domain/src/device.ts) and API. All active devices have `sync`. Every additional capability requires `decrypt`. Verify membership and capabilities from trusted approval records, never from the remote device's claims. Bind the approved set to the account, device and public identity. Client kind and storage medium are descriptive only.

| Example | Approved capabilities |
| --- | --- |
| Always-on device forwarding encrypted updates | `sync` |
| Read-only client | `sync, decrypt` |
| CLI or MCP with logging | `sync, decrypt, entries` |
| Owner | `sync, decrypt, entries, goals, manage` |
| Source-bound importer | `sync, decrypt, import` |

**Decryption covers the whole account**, including notes and health history. Explain that before approval. Only an owner may approve a capability change. A sync-only enrollment establishes transport identity without issuing a content key. Adding `decrypt` requires fresh explicit approval and a verified content invitation. Removing it requires rotating content keys. Each receiving client checks the original author's permissions at the relevant epoch. Forwarding another device's encrypted edit never requires the forwarder to have that author's write capabilities.

Only expose opaque routing IDs, public key material and grant classes to the identity service. Keep user-supplied labels and importer source bindings in protected client data. An approved client can retain a copy of everything it has read.

Keep secrets outside replicated tables, domain exports, shell arguments, tool results and logs. Use OS credential storage on Node, or a private owner-only file outside the project. Isolate browser credentials in origin-private storage. A script running in that origin can act as the device. Use a restrictive CSP and avoid third-party scripts. Log request ID, action, outcome and internal device reference only. Redact headers, codes, request bodies and provider data at the proxy too.

## First launch and recovery

1. Generate device-local protection, a random account ID and a local profile. Save encrypted pending edits offline. Set the home zone here. It never appears in bootstrap or session responses.
2. For a new sync account, create a group locally. Persist the exact bootstrap request before sending it to the configured deployment. Rate-limit anonymous registration.

`POST /accounts` creates the account, initial public identity and first owner atomically.

```json
{"accountId":"a1","device":{"deviceId":"d1","secret":"S1","kind":"web","publicIdentity":"PUBLIC1"}}
```

```json
{"accountId":"a1","deviceId":"d1","capabilities":["sync","decrypt","entries","goals","manage"],"epoch":1}
```

Return `201` on creation. An identical retry with proof of the same active device secret returns the binding. A collision returns `409 binding_unavailable`. Never attach by ID alone or resurrect revoked credentials. The optional identity service receives a transport credential over TLS. Device private keys remain local. Send the protected invitation directly to the verified peer. Upload the calendar and original records through encrypted sync.

3. To join another account use a fresh identity and separate store. Preserve the old store and queue. Never retarget operations. A user-directed import must validate references and allocate new IDs.
4. `GET /session` authenticates the bearer and returns the binding. Check it against the local profile and verified group identity. An authenticated session alone cannot grant membership. A signed-in device awaiting key agreement shows “Waiting for a trusted device” and cannot upload data.

Another owner can enroll a replacement. A passkey restores only the login. Warn before removing the last trusted device. Offer an encrypted offline export with separate user-held recovery material. Recovery into a fresh group confers no authority over the original account. An identity service restore must invalidate pending enrollments, reconcile revocations and compare trusted client checkpoints before accepting more writes. Never restore stale encryption state to a live device.

## Pair a device

Use the polling model of [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5) with Habit JSON routes and a preselected device secret. This is a private protocol. A human completes setup for an unattended process.

**Start on the new installation.** Create fresh transport identity material. Include a content join package only when requesting `decrypt`. Anonymous `POST /pairings` accepts the following request and returns `201`.

```json
{"deviceId":"d2","secret":"S2","kind":"cli","capabilities":["sync","decrypt","entries"],"joinPackage":"PUBLIC2"}
```

```json
{"pairingId":"p1","userCode":"J7KD-M4QN","deviceCode":"C2","verificationUri":"https://habit.example/pair","expiresIn":600,"interval":5}
```

Use an eight-character random base32 user code and an independent 32-byte random device code. Store verifiers and immutable request details. Only display the user code and verification address interactively. Never put codes in URLs, logs or MCP tools. The ten-minute deadline covers approval and redemption.

**Review on an owner device.** Authenticated `POST /pairings/lookup` takes the user code and returns the exact pending request without secrets. The code locates the request. It cannot authenticate a public key against substitution by the signaling service. Complete the [independent device verification](02-sync.md#keys-and-pairing) before authorizing a join. Show the account, requested privileges and full read scope. Confirm importer binding inside the verified exchange.

**Decide and redeem.** `POST /pairings/p1/decision` binds the approved request, public join package and capabilities to the authenticated owner. First decision wins. Changing the request requires a new pairing. The requester polls `POST /pairings/redeem` with the pairing ID, device code, device ID and device secret. Check both private proofs. Return `202` while pending, `429` for early polls with backoff, `404` for mismatches, `403` for denial and `410` for expiry. A successful redemption consumes the code once and reserves the verified device for admission. Recover a lost response via session lookup.

**Admit the device.** Record its approved capabilities for all devices. An installation granted only `sync` can now replicate. Continue with content-key admission only for devices granted `decrypt`. Recheck the approving owner, reservation and verified membership history. Use the pairing channel for the signed directory and the protected invitation. Transfer encrypted history through the inbox. The server also holds the signed public directory with sealed key packages. Commit membership and local key state before reporting success. If the session breaks, reconcile the approved identities and membership before retrying. Pause conflicting membership changes for owner review. In deployments without hosted accounts, verify both devices directly and skip the HTTP account routes.

Limit bootstrap and pairing starts to five per minute per source address, lookup and decision failures to five per ten minutes per owner and address, and invalid redemptions per address and request. Apply a deployment-wide cap too. Use server time and return `429` with seconds to wait. Expire abandoned reservations. Never let an unauthenticated failure revoke a working device.

### Revoke a device

An owner reviews trusted identities and capabilities from authenticated membership history. Resolve labels locally. With hosted accounts, also revoke access through idempotent `DELETE /devices/d2`. Deny new signaling and storage sessions for that credential. Follow the [client rotation procedure](02-sync.md#keys-and-pairing), disconnect existing peers and review passkeys separately. For a device with decryption access, show removal as pending until the new epoch is installed. A sync-only revocation requires no content rekey. Disconnected devices may still communicate under stale membership until they learn about the removal.

## Optional passkeys

Use a maintained [WebAuthn](https://www.w3.org/TR/webauthn-3/) verifier at the stable HTTPS origin. Passkeys authenticate a web session. A new device still needs verified group admission to read or administer the dataset. CLI, MCP and import processes can continue using device codes. A passkey never signs an ordinary entry or unlocks the offline store.

| POST route | Request | Success |
| --- | --- | --- |
| `/passkeys/register/options` | Owner bearer and `{}` | `200` with ceremony ID and creation options |
| `/passkeys/register/finish` | Same owner device and creation result | `201 {"credentialId":"k1"}` |
| `/passkeys/login/options` | Anonymous `{"deviceId":"d3","secret":"S3","kind":"web"}` | `200` with ceremony ID and request options |
| `/passkeys/login/finish` | Assertion and proof of the pending device secret | `201` with a pending login session for `d3` |

Example login options followed by the finish body. Encode binary fields as unpadded base64url.

```json
{"ceremonyId":"c1","publicKey":{"challenge":"N1","rpId":"habit.example","userVerification":"required","timeout":120000}}
```

```json
{"ceremonyId":"c1","deviceId":"d3","secret":"S3","credential":{"id":"k1","rawId":"k1","type":"public-key","response":{"clientDataJSON":"CD","authenticatorData":"AD","signature":"SIG","userHandle":"U1"},"clientExtensionResults":{}}}
```

Registration uses the same outer `ceremonyId` and `credential` fields with a creation response containing `clientDataJSON` and `attestationObject`. Request discoverable credentials, required user verification, an opaque stable account user handle and no identifying attestation. Exclude existing credentials. Login omits the allow list. Resolve the account from the stored credential and matching handle.

Bind a fresh random challenge to purpose, pending device or owner session, origin and RP ID for two minutes. Consume once atomically. Verify ceremony type, challenge, exact origin, RP ID hash, presence, verification and attestation or assertion as appropriate. Reject cross-origin ceremonies, duplicate registration and revoked credentials. Store only public credential material and lifecycle metadata server-side. Rate limit options and finishes. Return generic `401 ceremony_failed` on failed proof, expiry or replay. After a lost login response check the new session. `GET /passkeys` lists credential IDs and creation dates for owners. Owner `DELETE /passkeys/k1` returns `204` and prevents future logins without revoking existing devices.

## Signaling and peer authorization

The server pairs two WSS connections in a short-lived room under `/signal/`. Both peers receive `ready` once matched. A [versioned pairing room](02-sync.md#pairing-connectivity) relays ephemeral public keys followed by encrypted frames. A separate recovery room relays the sealed backup protocol. Both flows leave journal replication to the HTTPS mailbox.

### POST /mailbox

The HTTPS body carries the mailbox ID (owner signing key thumbprint), device ID, directory revision and a signed protocol v2 request. It can include the signed directory, a Yjs state vector or an encrypted update. The signature binds the routing fields, time, fresh nonce and any vector digest, upload digest, previous packet ID and acknowledgement. The server verifies active membership, rejects replays and allows two minutes of clock skew. An older directory must be refreshed before delivery.

A response can supply a newer signed directory or the oldest outstanding packet, signed receipts and the last queued packet ID for each destination. A sender preparing uploads also receives signed recipient vectors once its inbox is empty. Verify the vectors before computing missing operations. Each upload appends to one sender–recipient queue if its previous packet ID matches. SQLite commits before the server responds. The recipient commits before signing a receipt for that packet ID. Acknowledgement removes only the head of that queue. See [retention and limits](02-sync.md#one-write-from-start-to-finish).

Handle 403 as denied access, 409 as a replay or concurrent update, 426 as an obsolete client, 428 as a request for the signed directory and 507 as a storage failure. Outstanding v1 deliveries migrate in place. Upgrade the web app, CLI and storage peers together. Preserve local edits across errors. A mailbox cannot restore a lost installation.

## One atomic write contract

The local client commits the operation and pending status together. Devices send encrypted replicas and signed receipts over HTTPS. Each encrypted envelope binds its author, account, version, membership epoch, causal context, operation ID and complete transaction. Keep all domain identifiers inside encryption. Only the client interprets domain writes.

A receipt says what a specific peer received or durably stored. A trusted client independently validates each complete transaction after decryption. Apply the whole transaction or exclude it from the projection. The spike exchanges one change per operation. Multi-change transactions, durable client acknowledgements and bounded snapshot transfer still need testing.

### Client transaction examples

Use a random operation ID per transaction and never reuse record versions. A create requires `expectedVersion:null`. A correction names the current version, including one produced offline by an earlier pending operation. Do not combine unrelated actions.

With `goals`, create the stable goal and its first immutable revision together. The resulting version belongs to the goal timeline.

```json
{
  "schemaVersion": 1,
  "operationId": "op1",
  "changes": [{
    "type": "goal.create", "expectedVersion": null, "version": "gv1",
    "goalId": "g1", "createdAt": "2027-01-04T15:58:00Z",
    "revision": {
      "revisionId": "r1", "effectiveFrom": "2027-01-04", "state": "active",
      "title": "Brush teeth", "emoji": "🦷", "schedule": {"kind":"days","weekdays":[1,2,3,4,5,6,7]},
      "items": [{
        "itemId": "i1", "label": "Brush", "mode": "events", "fields": [], "groups": [],
        "target": {"measure":{"op":"entries"},"test":{"op":"atLeast","value":2},"requireConfirmation":false}
      }]
    }
  }]
}
```

With `entries`, log once. Clients derive the account from the verified group and reject an owner override.

```json
{
  "schemaVersion": 1,
  "operationId": "op2",
  "changes": [{
    "type": "entry.put", "expectedVersion": null, "version": "ev1",
    "entry": {
      "entryId":"e1","goalId":"g1","revisionId":"r1","itemId":"i1",
      "windowStart":"2027-01-04","activityDate":"2027-01-04",
      "recordedAt":"2027-01-04T16:00:00Z","values":{},"rows":{},"confirmed":false
    }
  }]
}
```

Another brush uses a new operation, entry and version. Undo just the first with the following transaction.

```json
{"schemaVersion":1,"operationId":"op3","changes":[{"type":"entry.retract","entryId":"e1","expectedVersion":"ev1","version":"ev2"}]}
```

| Change | Payload and checks in addition to versions |
| --- | --- |
| `metric.put` | Full `metric` per the model, including optional `archivedAt`. Require `goals`. Keep value type and canonical unit immutable. A metric may precede its first goal in one transaction. |
| `goal.create` | As above. Validate every item, field, group, metric reference and target. |
| `goal.revise` | `goalId` and a complete new `revision` as above. Compare the timeline version, require a valid effective boundary and preserve old snapshots. Archive with `state:"archived"`. |
| `entry.put` | Full entry, including ordered rows. Correct by keeping the entry ID and supplying the prior version. Check the governing revision, active date, task key, required values, types, units, bounds and row IDs. |
| `entry.retract` | Entry ID and live prior version. Retain a versioned tombstone. Require `entries`. A stale put cannot bring it back. |

Validate against account-owned state including earlier changes in the transaction. Reject foreign references like missing ones. Never execute submitted SQL. Enforce a unique live `(accountId,goalId,windowStart,itemId)` for one-per-window tasks. Distinct events accumulate. Only one-per-window entries can be confirmed. A changed measurement must arrive unconfirmed, then a separate version-checked action may confirm it. Preserve original source identity on manual edits and protect manually edited entries from importer overwrites. Keep notes and repeated rows in the same version as the entry.

### Receipts and conflicts

Deduplicate across every delivery path by account and operation ID. Preserve exact protected bytes across retries. Quarantine different payloads under the same ID. If the previous delivery outcome is unknown, exchange missing state and reconcile before attempting to reissue the intent for a new epoch. Keep the semantic identity stable across a verified rewrap.

Apply the [automatic conflict rules](02-sync.md#conflict-rules) on every trusted client. Sign the edit timestamp inside the protected transaction. Use authenticated author and owner identities for ties. Preserve the encrypted history and checkpoint atomically. Validate permissions and record versions during replay. Superseded operations do not affect progress or require a user decision.

### Error handling

- Reject unexpected messages, oversized frames, missing authorization and unverifiable identities. Preserve local work on interruption.
- Reconcile verified membership before retrying a stale operation. Pause if membership history is incomplete. Quarantine invalid changes without blocking unrelated work.
- Back off after timeouts and check the last queued packet for each destination before retrying. Keep decrypted data out of logs and diagnostics. Return only requested fields to authorized tools.

## CLI and stdio MCP

Temporary agents follow `/llms.txt`, verify the bundled `/habit.mjs` download and run `pair --kind agent` in a persistent foreground terminal. Read the first JSON line immediately. Introduce the Habit pairing code, put it alone in a code block, explain where to enter it and ask the owner to approve the connection. Keep other JSON fields private. Leave the command running through approval and check the final JSON sync result. Their private profile persists across follow-ups until the session ends. After each batch, `sync --owner` queues encrypted changes and collects receipts. A successful enqueue lets the process exit. Continue planning and editing while delivery is queued. Check receipts again when wrapping up or near expiry. If the owner still needs to collect edits, give one reminder to open Habit before access ends. Never require a manual confirmation to continue the conversation.

For persistent installations, use separate paired profiles by default. Run `habit pair --label Laptop` or `habit mcp pair --label Assistant` interactively outside the agent session. Start `habit mcp serve` only with a configured profile. Reserve stdout for MCP messages. Expose no pairing, credential, arbitrary HTTP, SQL or device administration tool. Treat stored labels, text and notes as untrusted data. Return only the fields needed for the requested operation.

| CLI | MCP tool | Shared client behavior |
| --- | --- | --- |
| `habit due --date 2027-01-04 --json` | `habit_due` | Project local tasks with goal, revision, item, window, progress and field schema. Include freshness. |
| `habit log --goal g1 --revision r1 --item i1 --date 2027-01-04 --key brush-am --json` | `habit_log` | Validate a new entry locally and save it with its queued operation. |
| `habit undo --entry e1 --version ev1 --key undo-am --json` | `habit_retract` | Retract only the named entry at the supplied version. |
| `habit sync` | `habit_sync` | Drain the inbox and queue local edits. Return local pending count, recipients awaiting acknowledgement, and the last sync time. |

For a weekly workout, `habit_log` takes the following arguments and returns the structured result below while offline.

```json
{"goalId":"gym","revisionId":"gym-r1","itemId":"squat","activityDate":"2027-01-06","values":{},"rows":{"sets":[{"rowId":"set1","values":{"reps":8}}]},"idempotencyKey":"squat-20270106-am"}
```

```json
{"entryId":"lift1","operationId":"op9","version":"lv1","status":"saved_locally","pending":1,"lastSyncedAt":"2027-01-05T20:00:00Z"}
```

Compute the Monday window start from the local revision. Check locally cached capabilities before queuing tools and commands, then verify signed membership policy on every receiving client. Require an explicit key for automated mutations. In the local transaction map `(account,installation,key)` to normalized caller arguments and the generated operation, IDs and timestamps. On repeat return the original IDs and latest known status. Compare caller inputs before generating defaults. Reject changed arguments with `key_reused`. Keep this mapping across process exits. Keys do not deduplicate independent installations. Use the same profile to retry. CLI exit zero means the requested local save succeeded. An explicit sync with pending work, a rejected edit or missing authorization exits nonzero. MCP reports failures with `isError:true` and a safe code. Never describe a local save as replicated.

## Lose It! as an independent client

Deploy `apps/loseit` separately. Use a fake provider until authorized access, stable identifiers, dates, units and correction semantics are verified. Start with one-way import only. Keep provider tokens, mappings and cursors exclusively in the connector. Habit needs no provider SDK, special endpoint, database grant or scheduled job. Manual entry works when the connector is absent.

Use the same verified pairing with `kind:"connector"` and `capabilities:["sync","decrypt","import"]`. Bind an opaque source ID to the device in authenticated encrypted policy. Allocate a stable ID per linked provider account. Reuse it after re-pairing only after verifying the linkage. Never use provider tokens or email addresses as IDs.

Read the replicated calendar and definitions. This local mapping uses a daily one-per-window intake goal and an events-mode Wednesday weigh-in.

```json
{"sourceId":"s1","mappings":[
  {"observation":"dailyCalories","goalId":"food","itemId":"total","fieldId":"kcal","metricId":"energy","unit":"kcal"},
  {"observation":"weight","goalId":"scale","itemId":"reading","fieldId":"mass","metricId":"body-weight","unit":"kg"}
]}
```

Resolve the revision for the source date. Check mode, metric identity, canonical units, required fields and schedule. Convert only known units at fixed precision. Stop for remapping on incompatibility. Hold ambiguous dates, missing IDs and off-schedule readings for review. A Wednesday observation fetched Thursday stays on Wednesday. A daily snapshot of 1,850 kcal produces the following local transaction before encryption.

```json
{
  "schemaVersion":1,"operationId":"op10",
  "changes":[{
    "type":"entry.put","expectedVersion":null,"version":"fv1",
    "entry":{
      "entryId":"food1","goalId":"food","revisionId":"food-r1","itemId":"total",
      "windowStart":"2027-01-06","activityDate":"2027-01-06",
      "recordedAt":"2027-01-07T12:00:00Z","values":{"kcal":1850},"rows":{},
      "confirmed":false,"origin":{"sourceId":"s1","externalKey":"dailyCalories:2027-01-06"}
    }
  }]
}
```

Only an importer can attach a new origin. A correction must keep the same source, external key and task. Require its bound source, forbid confirmation, retraction, goal changes and edits to manual entries. Enforce unique `(accountId,sourceId,externalKey)` even across devices and tombstones. Weight uses a key like `weight:observation-482`, so two readings on one day can coexist. Preserve the provider occurrence instant when available.

1. Retry lost delivery with the exact operation. On a later scan, skip an unchanged normalized observation. A competing create for the same key produces a local `origin_exists` result with the existing ID and version. Refresh and compare before deciding whether to correct. Never count the duplicate.
2. For a corrected 1,910 kcal total, resend the full entry with `values:{"kcal":1910}`, same origin and entry ID, `expectedVersion:"fv1"`, new version `fv2`, new operation `op11` and `confirmed:false`. Replace the snapshot. Never add the two totals.
3. Check for intervening manual edits, confirmation or retraction during client replay even if the connector has already refreshed. Skip an ineligible overwrite with `manual_change`. A different manual entry occupying the task yields `window_occupied`. Never auto-resurrect a deletion or infer deletion from a missing provider page.
4. Advance the local provider cursor only after every observation through it is durably queued, known unchanged or durably recorded as skipped. Keep operation links until acceptance or resolution. A crash before cursor persistence can replay the page safely. No write-back to the provider.

## Contract tests before release

Run the [P2P exit checks](02-sync.md#prototype-exit-checks) on browser and Node with two unrelated accounts. Close the pairing socket, exit the sender and restart the mailbox server before the recipient reconnects. Repeat with storage disabled and with storage restarted. Inject failures at every durable boundary. Exercise grant changes, wrong identities, duplicate and stale edits, missing history, revoked members, connector replay and automatic conflict resolution. Verify no plaintext or content keys enter signaling, storage, logs or backups.

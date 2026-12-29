# 04 · Habit API and authentication

**Proposed v1 contract.** A fresh install can log a week of activity without contacting a server. When it connects, it can create a private anonymous account for those records or pair with an existing account. Each installation has its own revocable credential. Losing the last credential can mean losing access.

Use the [data model](01-data-model.md) for record shapes, validation and scoring, and the [sync plan](02-sync.md) for storage and delivery. This plan defines the boundary between those systems. Examples abbreviate UUIDs, secrets and WebAuthn binary values. Dates and field values are literal.

## Trust and transport

Serve JSON under `/v1` on the configured [tailnet HTTPS origin](../nix/README.md). Examples omit the prefix. Require `Content-Type: application/json` on bodies, reject unknown properties and duplicate keys, and return `Cache-Control: no-store`. Exclude API traffic from service worker caches. Allow only the configured web origin, reject foreign Origin headers and use no ambient cookie authentication. Native clients may omit Origin. Never forward credentials on redirects.

A device creates a random UUID and a 32-byte cryptographically random secret before enrollment. Persist both before sending anything. Never reuse a device ID across enrollment attempts, except to retry the same request. Enforce uniqueness across enrollment routes, including revoked identities. The API credential is `Authorization: Bearer <deviceId>.<base64url-secret>`. Store only a verifier of the secret on the server and compare in constant time. A device ID, account ID, network location or user code alone grants no access. Look up the active device, account and grants on **every** protected request, including retries. Serialize revocation with the final authorization check at write commit, enrollment and token issuance.

| Grant | Authority |
| --- | --- |
| `read` | Download the account's calendar, metrics, goals, revisions, entries and tombstones. |
| `entries` | Create, correct, confirm and retract entries. |
| `goals` | Create or edit metrics and append goal revisions, including archival. |
| `manage` | Inspect and revoke devices, approve pairing and manage passkeys. |
| `import` | Create unconfirmed sourced entries and correct untouched entries for one approved source ID. |

All devices get `read`. An owner gets `read,entries,goals,manage`. Only an owner can grant owner access, with explicit confirmation. Offer CLI and MCP `read,entries` by default, or just `read`. An importer gets exactly `read,import` with a source binding. Check grants independently of the self-reported client kind. Reject combinations outside these profiles, except that an interactive CLI can also request `goals` with `read,entries`. Treat owner access as full control, including the ability to add another owner.

**Read access covers the whole account**, including notes and health history. Show that fact before approval. Field mappings limit what the importer intends to write and do not restrict downloads. Decline pairing if that disclosure is unacceptable. The API, replication service and database operators can see plaintext. Protect backups accordingly. Revocation cannot recall exports or wipe an offline copy.

Keep secrets outside replicated tables, domain exports, shell arguments, tool results and logs. Use OS credential storage on Node, or a private owner-only file outside the project. Isolate browser credentials in origin-private storage. A script running in that origin can act as the device. Use a restrictive CSP and avoid third-party scripts. Log request ID, action, outcome and internal device reference only. Redact headers, codes, request bodies and provider data at the proxy too.

## First launch and recovery

1. Create a local store keyed by deployment and local account ID, with a device ID and fixed home zone. Save edits and queued changes together. No HTTP, passkey or server-issued ID is needed. Show local saves as pending until accepted.
2. For a new account, persist the exact bootstrap request and retry it before uploading anything. This endpoint is anonymous and rate limited. Only the configured deployment may receive the installation secret.

```http
POST /accounts
Content-Type: application/json

{"accountId":"a1","calendar":{"timeZone":"America/Los_Angeles","units":{}},"device":{"deviceId":"d1","secret":"S1","kind":"web","label":"Phone"}}
```

```json
{"accountId":"a1","deviceId":"d1","grants":["read","entries","goals","manage"],"timeZone":"America/Los_Angeles"}
```

Create account, calendar and first owner atomically (`201`). An identical replay with proof of the same active secret returns `200` and the original binding. A claimed ID with different enrollment data returns `409 binding_unavailable`. Never attach to an existing account by ID, reset its calendar or resurrect a revoked credential. On an ambiguous timeout retain IDs and secret. On a collision retain the dataset for explicit recovery. Once bound, authenticate with the bearer and drain the original queue.

3. To join instead, use a fresh device identity and store for the returned account. Keep the old store and queue intact. Never retarget queued operations or merge by matching labels. A user-directed import must validate references and allocate IDs in the destination.
4. `GET /session` with a bearer returns `200` with the same binding shape and, for importers, `sourceId`. Verify the binding against the store before connecting sync. A revoked client needs fresh enrollment through pairing or passkey recovery. Resume retained work only after confirming the same account and rechecking grants. A different account gets a separate store.

Another owner or a previously enrolled passkey can restore access. Warn before removing the last recovery route. With neither, a user can import a local data export into a new account. An export conveys no authority over the original account. After a server restore, invalidate pre-restore sessions and pending grants, reconcile revocations against trusted records and require reauthorization before resuming sync. Do not rely on a stale backup to decide which devices remain trusted.

## Pair a device

Use the polling model of [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5) with Habit JSON routes and a preselected device secret. This is a private protocol. A human completes setup for an unattended process.

**Start on the new installation.** Anonymous `POST /pairings` returns `201`.

```json
{"deviceId":"d2","secret":"S2","kind":"cli","label":"Laptop","grants":["read","entries"]}
```

```json
{"pairingId":"p1","userCode":"J7KD-M4QN","deviceCode":"C2","verificationUri":"https://habit.example/pair","expiresIn":600,"interval":5}
```

Generate a unique live eight-character random base32 user code and an independent 32-byte random device code. Store verifiers, immutable request details and a server deadline. Display only the user code and configured verification address in the interactive setup channel. Never put codes in URLs. Keep the device code on the requester. The ten-minute deadline includes approval and redemption.

**Review on an owner device.** Authenticated `POST /pairings/lookup` with `{"userCode":"J7KD-M4QN"}` returns `200` and the following preview.

```json
{"pairingId":"p1","deviceId":"d2","label":"Laptop","kind":"cli","grants":["read","entries"],"expiresAt":"2027-01-04T16:10:00Z"}
```

Compare the code on the intended device, its untrusted label, requested access and the approving account. Never auto-approve a link. Submit `POST /pairings/p1/decision` with `{"userCode":"J7KD-M4QN","decision":"approve"}` or `"deny"`. Return `204`. Check the exact pending request and code together. First decision wins. Approval binds the account and approver from authentication, with exactly the reviewed grants. A changed request needs a new code. Reject a decision for a pairing ID other than the one previewed by this owner device. Unknown, expired and already decided lookups return the same `404 pairing_unavailable`.

**Redeem on the requester.** Anonymous `POST /pairings/redeem` requires both private proofs.

```json
{"pairingId":"p1","deviceCode":"C2","deviceId":"d2","secret":"S2"}
```

- While pending return `202 {"status":"pending","interval":5}`. Poll no faster than the returned seconds. Early polls get `429 slow_down` with `Retry-After`, increasing the interval by five seconds. Back off on timeouts.
- Verify both proofs before revealing state. Return `404 pairing_unavailable` for a mismatch, `403 pairing_denied` for denial or a revoked approver and `410 pairing_expired` at the deadline. Stop polling on terminal errors.
- On approval, recheck the approver's authority, consume the request and activate the device atomically. Return `201 {"accountId":"a1","deviceId":"d2","grants":["read","entries"],"timeZone":"America/Los_Angeles"}`. Concurrent or repeated redemption cannot issue another credential. On `409 already_consumed` or lost success, check `GET /session` using the persisted secret before restarting.

Limit bootstrap and pairing starts to five per minute per source address, lookup and decision failures to five per ten minutes per owner and address, and invalid redemptions per address and request. Apply a deployment-wide cap too. Use server time and return `429` with seconds to wait. Expire abandoned reservations. Never let an unauthenticated failure revoke a working device.

### Revoke a device

`GET /devices` requires `manage` and returns `200 {"devices":[{"deviceId":"d2","label":"Laptop","kind":"cli","grants":["read","entries"],"pairedAt":"2027-01-04T16:03:00Z","revokedAt":null}]}` (one example row). Include source bindings when applicable. `DELETE /devices/d2` by an owner returns `204` even if already revoked in this account. Foreign and unknown IDs return `404`. Permit self-revocation after a recovery warning. Invalidate pending approvals by that device and reject future API access immediately. Do not delete its entries. A lost device with a usable passkey may regain access, so review passkeys separately.

## Optional passkeys

Use a maintained [WebAuthn](https://www.w3.org/TR/webauthn-3/) verifier at the stable HTTPS origin. Passkeys recover owner access through the web client. CLI, MCP and import processes can continue using device codes. A passkey never signs an ordinary entry or unlocks the offline store.

| POST route | Request | Success |
| --- | --- | --- |
| `/passkeys/register/options` | Owner bearer and `{"label":"Personal key"}` | `200` with ceremony ID and creation options |
| `/passkeys/register/finish` | Same owner device and creation result | `201 {"credentialId":"k1","label":"Personal key"}` |
| `/passkeys/login/options` | Anonymous `{"deviceId":"d3","secret":"S3","kind":"web","label":"New phone"}` | `200` with ceremony ID and request options |
| `/passkeys/login/finish` | Assertion and proof of the pending device secret | `201` with the owner binding for `d3` |

Example login options followed by the finish body. Encode binary fields as unpadded base64url.

```json
{"ceremonyId":"c1","publicKey":{"challenge":"N1","rpId":"habit.example","userVerification":"required","timeout":120000}}
```

```json
{"ceremonyId":"c1","deviceId":"d3","secret":"S3","credential":{"id":"k1","rawId":"k1","type":"public-key","response":{"clientDataJSON":"CD","authenticatorData":"AD","signature":"SIG","userHandle":"U1"},"clientExtensionResults":{}}}
```

Registration uses the same outer `ceremonyId` and `credential` fields with a creation response containing `clientDataJSON` and `attestationObject`. Request discoverable credentials, required user verification, an opaque stable account user handle and no identifying attestation. Exclude existing credentials. Login omits the allow list. Resolve the account from the stored credential and matching handle.

Bind a fresh random challenge to purpose, pending device or owner session, origin and RP ID for two minutes. Consume once atomically. Verify ceremony type, challenge, exact origin, RP ID hash, presence, verification and attestation or assertion as appropriate. Reject cross-origin ceremonies, duplicate registration and revoked credentials. Store only public credential material and lifecycle metadata server-side. Rate limit options and finishes. Return generic `401 ceremony_failed` on failed proof, expiry or replay. After a lost login response check the new session. `GET /passkeys` lists credential IDs, labels and creation dates for owners. Owner `DELETE /passkeys/k1` returns `204` and prevents future logins without revoking existing devices.

## Downloads and authorization

With a device bearer, `POST /sync/token` takes `{}` and returns `200`.

```json
{"endpoint":"https://sync.habit.example","token":"signed-download-token","expiresAt":"2027-01-04T16:08:00Z"}
```

Issue a signed token for at most 300 seconds. Pin the replication endpoint, issuer, audience, verification keys and allowed algorithm. These example claims cover 16:03 to 16:08 UTC on January 4, 2027.

```json
{"iss":"https://habit.example","aud":"habit-sync","sub":"a1","device_id":"d2","iat":1799078580,"exp":1799078880}
```

Use the authenticated subject as account ID on **every** [sync stream](https://docs.powersync.com/sync/streams/parameters), including nested records and tombstones. Never accept a caller's account filter as proof. No device, passkey, ceremony, receipt or secret tables in streams. Give replication only the required read access. The API rejects download tokens as device credentials. Never send a device bearer to the sync host.

Refresh through Habit before expiry. Require the service to stop delivery at expiry even on an open stream. Budget at most five minutes of residual read access after revocation, including clock tolerance. Measure connected and reconnecting sessions. If the prototype cannot enforce that bound, require a disconnect mechanism or change the design before adoption. A failed renewal pauses replication and leaves local data intact.

Read goals, due tasks and history through the shared local client. The replication adapter owns checkpoints and upload delivery. There is no separate Habit pull cursor or REST endpoint for derived scores.

## One atomic write contract

`POST /writes` with a device bearer carries one ordered transaction from the client SDK. Use an account-scoped `operationId` for the whole transaction and client-generated `version` IDs for each resulting record. A create requires `expectedVersion:null`. A replacement compares the current version under lock. Keep versions opaque and never reuse them. Offline operation B can name the version produced by pending A. Do not combine unrelated user actions into one transaction.

### Create a goal and record an event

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

With `entries`, log once. The wire entry omits `accountId`. The server fills it from the bearer and rejects an owner override anywhere in a write.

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

Return `200` only after durable commit. Results follow request order.

```json
{"operationId":"op2","status":"accepted","results":[{"id":"e1","version":"ev1"}]}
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

Validate against account-owned state including earlier changes in the transaction. Reject foreign references like missing ones. Never execute submitted SQL. Enforce a unique live `(accountId,goalId,windowStart,itemId)` for one-per-window tasks. Distinct events accumulate. Only one-per-window entries can be confirmed. A changed measurement must arrive unconfirmed, then a separate version-checked action may confirm it. Preserve original source identity on manual edits and mark the entry manually touched for import review. Keep notes and repeated rows in the same version as the entry.

### Receipts and conflicts

Authenticate and check grants before looking up receipts. Serialize claims on `(accountId,operationId)`. Compare the entire canonical JSON request, including order of changes, ignoring object key order and whitespace. Store a digest and final result with the accepted transaction. Keep receipts and tombstones for the life of the account while offline retries are unbounded. Same payload returns the original status and body even after later edits. Different payload returns `409 operation_reused`. Never regenerate timestamps or versions during transport retries.

For a well-formed authorized transaction that fails domain checks, roll back **all** changes and persist its rejected result and attempted payload for review before returning a terminal response. Within the account, allow review only by the originating device or an owner. Only owners can dismiss a conflict involving a manual change. Avoid retaining untrusted authentication bodies. A competing weight correction returns the following `409` response.

```json
{
  "error":{"code":"version_conflict","requestId":"q7","changeIndex":0,"path":"/changes/0/expectedVersion"},
  "operationId":"op7","conflictId":"cf1",
  "current":{"id":"weight1","version":"wv3","retracted":false}
}
```

- `409 version_conflict` covers concurrent changes to entries, rows, metrics or goal timelines and edit versus retract. `409 window_occupied` identifies the live entry already in a singleton window. `409 revision_changed` flags a previously valid log displaced by a schedule edit. Never silently move a log to today or credit both proposals.
- Save the attempted transaction and reason durably on the client **before** completing a permanently rejected queue item. Restore accepted state through replication. Mark dependent edits for review if their base never committed. Continue unrelated uploads. Exclude rejected proposals from scores. On a failed local review save, keep the queue item.
- `GET /conflicts/cf1` returns `200` with `{conflictId, attempted, current, status}` where `attempted` is the original transaction and `current` is the latest record with version or tombstone. Owners can list open IDs via `GET /conflicts`. To keep the accepted state, `POST /conflicts/cf1/dismiss` with `{}` returns `204`. To apply a reviewed change, send a new transaction with top-level `resolves:"cf1"`, a fresh operation ID and the current version. Check review rights, matching affected records and normal grants again. Close the conflict atomically on success. A second race remains reviewable. To accept an imported correction after a manual change, an owner submits the reviewed entry as a manual edit. For reassignment preserve the activity date and choose a valid task explicitly.

### Error handling

Use a stable machine code and request ID. Optional fields identify the first offending change and JSON Pointer. Never echo secrets, unrelated account IDs or raw exceptions. A missing required field returns `422` with the field path.

```json
{"error":{"code":"required_field","requestId":"q8","changeIndex":0,"path":"/changes/0/entry/values/kcal"},"operationId":"op8"}
```

| HTTP and example code | Client action |
| --- | --- |
| `400 invalid_request`, `413 too_large`, `415 unsupported_media_type` | Reject malformed input before mutation. Cap a transaction at 100 changes and 1 MiB. Retain failed work locally for correction. |
| `401 invalid_device`, `403 insufficient_grant` | Stop protected uploads, keep the queue and request reauthorization. Never bootstrap a replacement automatically. |
| `404 not_found` | Unknown and inaccessible resources are indistinguishable. For embedded references use `422 invalid_reference` without disclosing ownership. |
| `409` conflict or reused operation | Review as above. Treat key reuse with changed input as a client error. |
| `422 unsupported_schema`, `422 required_field` | Keep the attempted edit. Upgrade or correct before submitting a new operation. |
| `429 rate_limited`, `503 unavailable`, other 5xx, timeout or lost response | Honor `Retry-After`, otherwise use bounded exponential backoff with jitter. Retry the identical transaction. Never acknowledge an uncertain commit. |

Pairing and ceremony errors use the route-specific behavior above. The client may keep saving offline during an outage. Report local durability, server acceptance and download freshness separately.

## CLI and stdio MCP

Use separate paired installations and persistent stores by default. Run `habit pair --label Laptop` or `habit mcp pair --label Assistant` interactively outside the agent session. Start `habit mcp serve` only with a configured profile. Reserve stdout for MCP messages. Expose no pairing, credential, arbitrary HTTP, SQL or device administration tool. Treat stored labels, text and notes as untrusted data. Return only the fields needed for the requested operation.

| CLI | MCP tool | Shared client behavior |
| --- | --- | --- |
| `habit due --date 2027-01-04 --json` | `habit_due` | Project local tasks with goal, revision, item, window, progress and field schema. Include freshness. |
| `habit log --goal g1 --revision r1 --item i1 --date 2027-01-04 --key brush-am --json` | `habit_log` | Validate a new entry locally and save it with its queued operation. |
| `habit undo --entry e1 --version ev1 --key undo-am --json` | `habit_retract` | Retract only the named entry at the supplied version. |
| `habit sync --json` | `habit_sync` | Attempt a bounded flush and refresh. Return pending count, last successful sync, conflicts and authorization state. |

For a weekly workout, `habit_log` takes the following arguments and returns the structured result below while offline.

```json
{"goalId":"gym","revisionId":"gym-r1","itemId":"squat","activityDate":"2027-01-06","values":{},"rows":{"sets":[{"rowId":"set1","values":{"reps":8}}]},"idempotencyKey":"squat-20270106-am"}
```

```json
{"entryId":"lift1","operationId":"op9","version":"lv1","status":"saved_locally","pending":1,"lastSyncedAt":"2027-01-05T20:00:00Z"}
```

Compute the Monday window start from the local revision. Check locally cached grants before queuing tools and commands, then enforce current grants at upload. Require an explicit key for automated mutations. In the local transaction map `(account,installation,key)` to normalized caller arguments and the generated operation, IDs and timestamps. On repeat return the original IDs and latest known status. Compare caller inputs before generating defaults. Reject changed arguments with `key_reused`. Keep this mapping across process exits. Keys do not deduplicate independent installations. Use the same profile to retry. CLI exit zero means the requested local save succeeded. An explicit sync with pending work, a rejected edit or missing authorization exits nonzero. MCP reports failures with `isError:true` and a safe code. Never describe a local save as replicated.

## Lose It! as an independent client

Deploy `apps/loseit` separately. Use a fake provider until authorized access, stable identifiers, dates, units and correction semantics are verified. Start with one-way import only. Keep provider tokens, mappings and cursors exclusively in the connector. Habit needs no provider SDK, special endpoint, database grant or scheduled job. Manual entry works when the connector is absent.

Pair with the same start request using `kind:"connector"`, `grants:["read","import"]` and `sourceId:"s1"`. Show and bind the source in the approval and session. Allocate an opaque stable ID per linked provider account and reuse it on re-pairing. Recover it from the owner's device inventory after reinstall. Verify the linkage before reuse. Never use an email or provider token as an identifier.

Read the replicated calendar and definitions. This local mapping uses a daily one-per-window intake goal and an events-mode Wednesday weigh-in.

```json
{"sourceId":"s1","mappings":[
  {"observation":"dailyCalories","goalId":"food","itemId":"total","fieldId":"kcal","metricId":"energy","unit":"kcal"},
  {"observation":"weight","goalId":"scale","itemId":"reading","fieldId":"mass","metricId":"body-weight","unit":"kg"}
]}
```

Resolve the revision for the source date. Check mode, metric identity, canonical units, required fields and schedule. Convert only known units at fixed precision. Stop for remapping on incompatibility. Hold ambiguous dates, missing IDs and off-schedule readings for review. A Wednesday observation fetched Thursday stays on Wednesday. A daily snapshot of 1,850 kcal becomes an ordinary `POST /writes` request.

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

1. Retry lost delivery with the exact operation. On a later scan, skip an unchanged normalized observation. A competing create for the same key gets `409 origin_exists` with the existing ID and version. Refresh and compare before deciding whether to correct. Never count the duplicate.
2. For a corrected 1,910 kcal total, resend the full entry with `values:{"kcal":1910}`, same origin and entry ID, `expectedVersion:"fv1"`, new version `fv2`, new operation `op11` and `confirmed:false`. Replace the snapshot. Never add the two totals.
3. Check for intervening manual edits, confirmation or retraction on the server even if the connector has already refreshed. Return `409 manual_change` for owner review. A different manual entry occupying the task yields `window_occupied`. Never auto-resurrect a deletion or infer deletion from a missing provider page.
4. Advance the local provider cursor only after every observation through it is durably queued, known unchanged or durably held for review. Keep operation links until acceptance or resolution. A crash before cursor persistence can replay the page safely. No write-back to the provider.

## Contract tests before release

Run the same write fixtures through browser and Node adapters against two synthetic accounts. Use a controllable server clock and inject failures at transaction boundaries. These complement the [storage prototype checks](02-sync.md#prototype-exit-checks).

| Exercise | Required observation |
| --- | --- |
| Cold offline launch after installation, create goal and event, restart, drop bootstrap response | One local event survives. Replaying enrollment creates one owner and uploads the original IDs once. Wrong secret cannot claim it. |
| Pair into account B with pending work in A | B starts in its own store. Neither queued changes nor idempotency keys cross accounts. |
| Guess a user code, poll early, deny, expire, swap secrets, race two approvals and redemptions | Throttling and terminal codes match the contract. No access from the user code alone. At most one account binding. Lost success recovers through session lookup. |
| Revoke during approval, upload, receipt replay and an open download | No new authorized operation after revocation commits. Renewal fails. Measure last delivered row within 300 seconds. Offline copy remains readable. |
| Replay a challenge, change origin or RP ID, omit verification, use a revoked key | No new device. A valid second key still restores access and leaves other devices independently revocable. |
| Forge an account field, use a foreign revision, inspect another account's conflict, change stream parameters, swap token audiences | No foreign data or mutation. Missing and foreign references give identical errors. |
| Commit metric, goal and invalid entry together, then send an unrelated valid edit | No partial records. Error points to the bad change. A crash before review persistence does not lose the failed edit or duplicate the next one. |
| Drop a write response, edit again, retry original, then alter its body | Exact retry returns the first receipt. Changed retry fails. Two distinct brushes score 2/2, retracting one restores 1/2. |
| Race two corrections, a row edit against undo, two singleton creates and two timeline revisions | One winner per race. Losing proposals remain reviewable. Only accepted records score. Resolution uses a fresh version check. |
| Exit CLI after offline save, retry the key after restart, repeat through MCP on its own profile | One entry per intended action. Changed arguments fail. Read-only profiles cannot write. No secret appears in output, logs or tool schemas. |
| Replay provider pages across restart and re-pair, correct a total, then confirm manually | One unconfirmed total before confirmation. Next provider change requires review. Distinct weight IDs survive. Wrong source, unit drift and off-day readings cannot silently change history. |

# 04 · Habit API and authentication

**Proposed encrypted relay contract.** A fresh installation can log a week offline. A trusted client handles [domain operations](01-data-model.md) and [key agreement](02-sync.md#keys-and-pairing). The service handles authentication, limited routing metadata, durable ciphertext delivery and receipts. The examples abbreviate opaque IDs and protocol bytes. Plaintext habit examples below are client-side fixtures only.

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

**Read access covers the whole account**, including notes and health records. Show that scope when approving an importer or agent. A trusted client enforces the grants above using the verified membership history. The relay enforces device revocation, account isolation, management routes and coarse read versus upload access. It cannot tell whether a decrypted payload is a permitted entry, goal or import. Other clients must reject operations outside the sender's verified grant, even if the relay stored them. A read-only device still needs access to the protocol messages required to maintain membership.

Only expose opaque routing IDs, public key material and grant classes to the relay. Keep user-supplied labels and importer source bindings in protected client data. An approved client can retain a copy of everything it has read.

Keep secrets outside replicated tables, domain exports, shell arguments, tool results and logs. Use OS credential storage on Node, or a private owner-only file outside the project. Isolate browser credentials in origin-private storage. A script running in that origin can act as the device. Use a restrictive CSP and avoid third-party scripts. Log request ID, action, outcome and internal device reference only. Redact headers, codes, request bodies and provider data at the proxy too.

## First launch and recovery

1. Generate device-local protection, a random account ID and a local profile. Save encrypted pending edits offline. Set the home zone here. It never appears in bootstrap or session responses.
2. For a new sync account, create a group locally. Persist the exact bootstrap request before sending it to the configured deployment. Rate-limit anonymous registration.

`POST /accounts` creates the account, initial public identity and first owner atomically.

```json
{"accountId":"a1","device":{"deviceId":"d1","secret":"S1","kind":"web","publicIdentity":"PUBLIC1"}}
```

```json
{"accountId":"a1","deviceId":"d1","grants":["read","entries","goals","manage"],"epoch":1}
```

Return `201` on creation. An identical retry with proof of the same active device secret returns the binding. A collision returns `409 binding_unavailable`. Never attach by ID alone or resurrect revoked credentials. The relay receives a transport credential over TLS. Device private keys remain local. Only protocol-protected key material passes through the relay. Upload the calendar and original records through encrypted sync.

3. To join another account use a fresh identity and separate store. Preserve the old store and queue. Never retarget operations. A user-directed import must validate references and allocate new IDs.
4. `GET /session` authenticates the bearer and returns the binding. Check it against the local profile and verified group identity. A relay session alone cannot grant membership. A signed-in device awaiting key agreement shows “Waiting for a trusted device” and cannot upload data.

Another owner can enroll a replacement. A passkey restores only the login. Warn before removing the last trusted device. Offer an encrypted offline export with separate user-held recovery material. Recovery into a fresh group confers no authority over the original account. A relay restore must invalidate pending enrollments, reconcile revocations and compare trusted client checkpoints before accepting more writes. Never restore stale encryption state to a live device.

## Pair a device

Use the polling model of [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5) with Habit JSON routes and a preselected device secret. This is a private protocol. A human completes setup for an unattended process.

**Start on the new installation.** Create fresh local key material through the selected group library. Anonymous `POST /pairings` accepts the following request and returns `201`.

```json
{"deviceId":"d2","secret":"S2","kind":"cli","grants":["read","entries"],"joinPackage":"PUBLIC2"}
```

```json
{"pairingId":"p1","userCode":"J7KD-M4QN","deviceCode":"C2","verificationUri":"https://habit.example/pair","expiresIn":600,"interval":5}
```

Use an eight-character random base32 user code and an independent 32-byte random device code. Store verifiers and immutable request details. Only display the user code and verification address interactively. Never put codes in URLs, logs or MCP tools. The ten-minute deadline covers approval and redemption.

**Review on an owner device.** Authenticated `POST /pairings/lookup` takes the user code and returns the exact pending request without secrets. The code locates the request. It cannot authenticate a public key against substitution by the relay. Complete the [independent device verification](02-sync.md#keys-and-pairing) before authorizing a join. Show the account, requested privileges and full read scope. Confirm importer binding inside the verified exchange.

**Decide and redeem.** `POST /pairings/p1/decision` binds the approved request, public join package and grants to the authenticated owner. First decision wins. Changing the request requires a new pairing. The requester polls `POST /pairings/redeem` with the pairing ID, device code, device ID and device secret. Check both private proofs. Return `202` while pending, `429` for early polls with backoff, `404` for mismatches, `403` for denial and `410` for expiry. A successful redemption consumes the code once and reserves the verified device for admission. Recover a lost response via session lookup.

**Admit the member.** Recheck the approving owner, reservation and current epoch. The owner uses the chosen protocol to add the verified member. Atomically record the membership transition and encrypted welcome at the expected epoch. Reject a competing transition and let the owner refresh and re-evaluate. Require authenticated membership policy changes originating from an authorized owner. No relay-only grant can authorize a group change. The requester verifies the welcome and sponsor, installs the authenticated history snapshot and catches up before reporting sync complete. Persist protocol state and delivery acknowledgements durably. Never leave an expired or denied pairing with access to group secrets.

Limit bootstrap and pairing starts to five per minute per source address, lookup and decision failures to five per ten minutes per owner and address, and invalid redemptions per address and request. Apply a deployment-wide cap too. Use server time and return `429` with seconds to wait. Expire abandoned reservations. Never let an unauthenticated failure revoke a working device.

### Revoke a device

An owner lists opaque device IDs, public identities, pairing dates, grants and revocations through `GET /devices`. Resolve labels from encrypted records. `DELETE /devices/d2` is idempotent for this account. Return `404` for unknown or foreign IDs. Block the removed credential and its unredeemed approvals immediately. Freeze application uploads until the owner-authenticated removal and key rotation are committed. A disconnected owner must catch up before completing removal. Display “Rotation pending” until remaining clients can verify the transition. A stale stream can expose old ciphertext during its token lifetime. No subsequent data may be protected with the old group state. Keep historical records and warn that prior copies cannot be erased. Review passkeys separately.

## Optional passkeys

Use a maintained [WebAuthn](https://www.w3.org/TR/webauthn-3/) verifier at the stable HTTPS origin. Passkeys authenticate a web session. A new device still needs verified group admission to read or administer the dataset. CLI, MCP and import processes can continue using device codes. A passkey never signs an ordinary entry or unlocks the offline store.

| POST route | Request | Success |
| --- | --- | --- |
| `/passkeys/register/options` | Owner bearer and `{}` | `200` with ceremony ID and creation options |
| `/passkeys/register/finish` | Same owner device and creation result | `201 {"credentialId":"k1"}` |
| `/passkeys/login/options` | Anonymous `{"deviceId":"d3","secret":"S3","kind":"web"}` | `200` with ceremony ID and request options |
| `/passkeys/login/finish` | Assertion and proof of the pending device secret | `201` with a pending relay session for `d3` |

Example login options followed by the finish body. Encode binary fields as unpadded base64url.

```json
{"ceremonyId":"c1","publicKey":{"challenge":"N1","rpId":"habit.example","userVerification":"required","timeout":120000}}
```

```json
{"ceremonyId":"c1","deviceId":"d3","secret":"S3","credential":{"id":"k1","rawId":"k1","type":"public-key","response":{"clientDataJSON":"CD","authenticatorData":"AD","signature":"SIG","userHandle":"U1"},"clientExtensionResults":{}}}
```

Registration uses the same outer `ceremonyId` and `credential` fields with a creation response containing `clientDataJSON` and `attestationObject`. Request discoverable credentials, required user verification, an opaque stable account user handle and no identifying attestation. Exclude existing credentials. Login omits the allow list. Resolve the account from the stored credential and matching handle.

Bind a fresh random challenge to purpose, pending device or owner session, origin and RP ID for two minutes. Consume once atomically. Verify ceremony type, challenge, exact origin, RP ID hash, presence, verification and attestation or assertion as appropriate. Reject cross-origin ceremonies, duplicate registration and revoked credentials. Store only public credential material and lifecycle metadata server-side. Rate limit options and finishes. Return generic `401 ceremony_failed` on failed proof, expiry or replay. After a lost login response check the new session. `GET /passkeys` lists credential IDs and creation dates for owners. Owner `DELETE /passkeys/k1` returns `204` and prevents future logins without revoking existing devices.

## Downloads and authorization

Allow an active device to download its account's ordered encrypted envelopes and authorized membership messages only. Derive account scope from authentication at every boundary. Restrict an unadmitted device to its own enrollment exchange. Never replicate bearer verifiers, passkey records or other devices' welcome material in the application stream.

If a separate replication service is selected, issue a scoped download token via `POST /sync/token`. Pin its endpoint, audience, issuer, verification keys and allowed algorithm. Limit the lifetime to 300 seconds including clock tolerance. Test that an open stream also stops. Reject download tokens as API credentials. Never send device bearers to a replication host. The adapter owns delivery checkpoints. A client additionally tracks the highest contiguous verified application sequence.

## One atomic write contract

`POST /writes` carries an authenticated encrypted transaction. An illustrative transport envelope follows. Use the chosen protocol's encoding and authenticated metadata binding for the final wire format.

```json
{"protocol":1,"deviceId":"d2","epoch":4,"operationId":"op2","message":"BASE64URL_PROTECTED_MESSAGE"}
```

Bind deployment, account, sender, epoch, operation ID and protocol version to the protected message. Check the sender against the authenticated installation. Reject unknown envelope fields, unsupported versions, excessive size, unauthorized senders and out-of-date epochs. Limit application envelopes to 1 MiB. After authorization, check for an existing receipt before rejecting a stale epoch. Atomically append the immutable bytes and assign the next account sequence.

```json
{"operationId":"op2","status":"stored","sequence":42}
```

A receipt records durable storage only. A client verifies the protected message and sender's historical grants, decrypts, and validates the ordered changes against its domain state. The entire transaction applies or none of it does. Limit the decoded transaction to 100 changes. All versions, expected versions, activity dates, provider keys, error paths and domain records below are **inside the ciphertext**.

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

Validate against account-owned state including earlier changes in the transaction. Reject foreign references like missing ones. Never execute submitted SQL. Enforce a unique live `(accountId,goalId,windowStart,itemId)` for one-per-window tasks. Distinct events accumulate. Only one-per-window entries can be confirmed. A changed measurement must arrive unconfirmed, then a separate version-checked action may confirm it. Preserve original source identity on manual edits and mark the entry manually touched for import review. Keep notes and repeated rows in the same version as the entry.

### Receipts and conflicts

Deduplicate on `(accountId,operationId)`. Return the original receipt for an identical authenticated envelope. A changed sender or different protected bytes yield `409 operation_reused`. Retain receipts while offline retries are unbounded. Retry the exact persisted bytes after timeouts. After a verified epoch change, first establish that a pending old envelope was never committed and cannot be accepted under the old epoch. Only then protect the intent again using the new group state. Never rewind the library's state.

Replay by contiguous sequence, never by arrival time. Preserve the first valid result and keep competing changes as local proposals. Every trusted client derives the same rejection and proposal identifier from the originating operation. For example, a stale correction yields `version_conflict` locally. Other local results include `window_occupied`, `revision_changed`, `origin_exists` and `manual_change`. There are no plaintext conflict routes.

Save the proposal, dependent edits and checkpoint atomically. Continue with unrelated work. An owner can dismiss a proposal or submit a replacement with a fresh operation ID, `resolves` reference and expected current version, all encrypted. Check grants again during replay. Preserve the original activity date on reassignment. Never count a rejected proposal.

### Error handling

- Malformed envelopes and size errors return `400` or `413`. Preserve the intent for local review.
- Invalid credentials or coarse permissions return `401` or `403`. Pause delivery and retain local work.
- A membership change returns `409 epoch_changed`. Refresh verified membership and reconcile receipts before retrying. Treat conflicting operation IDs as errors.
- Rate limits, outages and unknown commit outcomes require backoff and exact replay. Keep decrypted data out of logs, errors and diagnostics. Return only explicitly requested fields to authorized tools.
- An invalid application payload is a local review decision. A missing or unverifiable protocol transition pauses the stream for repair.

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

Compute the Monday window start from the local revision. Check locally cached grants before queuing tools and commands, then verify signed membership policy on every receiving client. Require an explicit key for automated mutations. In the local transaction map `(account,installation,key)` to normalized caller arguments and the generated operation, IDs and timestamps. On repeat return the original IDs and latest known status. Compare caller inputs before generating defaults. Reject changed arguments with `key_reused`. Keep this mapping across process exits. Keys do not deduplicate independent installations. Use the same profile to retry. CLI exit zero means the requested local save succeeded. An explicit sync with pending work, a rejected edit or missing authorization exits nonzero. MCP reports failures with `isError:true` and a safe code. Never describe a local save as replicated.

## Lose It! as an independent client

Deploy `apps/loseit` separately. Use a fake provider until authorized access, stable identifiers, dates, units and correction semantics are verified. Start with one-way import only. Keep provider tokens, mappings and cursors exclusively in the connector. Habit needs no provider SDK, special endpoint, database grant or scheduled job. Manual entry works when the connector is absent.

Use the same verified pairing with `kind:"connector"` and `grants:["read","import"]`. Bind an opaque source ID to the device in authenticated encrypted policy. Allocate a stable ID per linked provider account. Reuse it after re-pairing only after verifying the linkage. Never use provider tokens or email addresses as IDs.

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
3. Check for intervening manual edits, confirmation or retraction during client replay even if the connector has already refreshed. Raise `manual_change` for owner review. A different manual entry occupying the task yields `window_occupied`. Never auto-resurrect a deletion or infer deletion from a missing provider page.
4. Advance the local provider cursor only after every observation through it is durably queued, known unchanged or durably held for review. Keep operation links until acceptance or resolution. A crash before cursor persistence can replay the page safely. No write-back to the provider.

## Contract tests before release

Run the [encrypted sync exit checks](02-sync.md#prototype-exit-checks) against two synthetic accounts in browser and Node. Inject crashes before and after every durable boundary.

- Drop bootstrap and pairing responses, substitute join packages, change grants, race decisions, deny or expire requests, and replay passkey challenges. Verify that no unauthorized member receives keys.
- Attempt cross-account reads and uploads. Verify throttling, revocation, rotation, receipt isolation and the stream expiry bound. An authenticated session without group access cannot read content.
- Retry a committed envelope after losing its receipt. Change the bytes under the same ID. Verify one stored copy, rejection of changed bytes and no duplicate credit.
- Queue an invalid domain transaction from an enrolled client followed by a valid one. Check the relay can store both and every trusted client rejects the first without partial application.
- Test CLI and MCP restart, connector replay and manual edits. Check that credentials, key material and provider identifiers never appear in routing fields or logs.

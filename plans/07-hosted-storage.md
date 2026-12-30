# 07 · Hosted storage peer

**Private Habit site.** Under Settings → Connections → Storage peers, make **Pair with this site** the primary action when the site offers an unpaired peer. One tap authorizes a sync-only device. No terminal, copied code or second screen is needed. Keep **Set up my own storage peer** available on every site.

## Scope and decisions

Start with **one hosted peer for one Habit account per site**. This matches the existing CLI store, which holds one installation. Multiple devices on that account share the peer through the signed membership directory. Independently created accounts need separate peers. If the site must serve unrelated users, decide that before implementation. Each account would need its own profile, authorization, quota, listeners and deletion policy.

Use the private network as the access boundary. No site login, identity headers or user allowlist are required. **Anyone who can reach the site can reserve the empty peer and pair it to their own account.** The first completed pairing occupies the slot until the operator clears it. Keep the site private and pair promptly after enabling hosting. Once paired, the existing signed membership and encrypted sync protocol still govern access to the replica.

## NixOS configuration

```nix
services.habit = {
  enable = true;
  origin = "https://habit.example";
  storagePeer = {
    enable = true;
    hosted.enable = true;
  };
};
```

- Add these options in [nix/module.nix](../nix/module.nix). Default hosted mode to off. Assert that both services and a pinned HTTPS origin are configured when enabled. Derive the displayed hostname and signaling destination from the pinned origin. Never accept a browser-supplied server URL.
- Preserve the current standalone unit, profile path and startup condition when hosted mode is off. In hosted mode run the same hardened `habit-peer` user with a new `habit storage-host` command and a dedicated private directory under `/var/lib/habit-peer/hosted`. Start before a profile exists. Refuse to switch modes over an existing standalone profile without explicit operator migration. Never silently replace or expose an existing store.
- Let [the Habit server](../apps/server/src/server.ts) forward only the three storage routes below to a Unix socket under `/run/habit-peer/`. Give the web service access to the socket through a dedicated group. Keep the private profile accessible only to the peer process. The existing HTTPS proxy continues to forward the entire site to Habit without extra routes or identity configuration. Document this in [nix/README.md](../nix/README.md).

## Browser and peer contract

All routes are same-origin, return `Cache-Control: no-store`, and stay outside the app shell cache. Require the exact configured Origin and JSON on mutations. Limit request sizes and attempts, expire reservations after two minutes, and redact bodies, room identifiers, tokens from logs.

| Request | Result |
| --- | --- |
| GET `/api/storage/status` | Return `available`, `busy` or `paired`. Include the public device ID only when paired so the owner can match local membership. Never allocate a peer on GET. |
| POST `/api/storage/pairings` | Reserve the empty store atomically for the owner's public account ID, device ID and signing key. Start a fresh sync-only enrollment. Return 201 with a one-use session token, expiry, rendezvous code and expected public peer identity once the listener is ready. |
| DELETE `/api/storage/pairings/current` | Require the short-lived token returned when this reservation was created. Cancel only the matching pending attempt. Never delete an installed profile. |

Treat 404 as unconfigured, 403 as a rejected origin or cancellation token, 409 as busy or already paired, 429 as throttled and 503 as temporarily unavailable. Distinguish an offline site from a disabled feature. Always allow manual setup. Keep an existing paired device visible even when discovery fails. Never send recovery keys, private signing keys or plaintext records to these endpoints.

## Enrollment and first sync

1. On opening the sheet, fetch status. Show the pairing action only on the local owner device. This UI check cannot prevent another account from claiming an empty peer. For an uninitialized browser, prepare the owner identity once using the same local state and recovery setup as [sync.pair](../apps/web/src/sync.ts). Keep that exact identity through the handshake. Guard against concurrent edits and profile changes.
2. On explicit confirmation, reserve the peer. The peer generates its own keys with `enrollment(label, 'sync')`. The browser connects through the existing WebRTC pairing room. The code only locates the session.
3. Add a hosted verification path to [pairing.ts](../packages/client/src/pairing.ts). The current review callback exposes only a label, access and comparison text. Before either side confirms, check the actual handshake identities against those exchanged through the same-origin HTTPS reservation. Check the sponsor account, owner ID and signing key on the peer, and the device ID, signing key, exact sync-only grant and absence of a receiving key on the browser. Retain channel binding, signed directory validation and authenticated sync. Never substitute an unconditional approval callback. Manual pairing keeps the two-device comparison.
4. Reuse [sponsor and enroll](../packages/client/src/session.ts). Before persisting the peer, verify its own directory entry grants only sync and its profile contains no content or receiving key. Use [openStore](../apps/cli/src/store.ts) for exclusive access and durable saves. Extract the existing sync and read-only recovery listeners from [the CLI](../apps/cli/src/main.ts) so both modes share retry, shutdown and recovery behavior.
5. Show **Storage is ready** only after the initial exchange succeeds and the browser completes a fresh authenticated sync against the persistent listener. Offer the recovery key and peer ID for safekeeping. Keep the normal automatic sync, backup and restore paths unchanged.

## Failure and lifecycle rules

| Situation | Required behavior |
| --- | --- |
| Two tabs race or the user cancels | Only one reservation wins. Release unused reservations on cancellation, timeout or restart. A stale token cannot cancel a later attempt. |
| Owner saved membership but the peer never installed | Reconcile status by device ID. If the peer is still empty, identify the incomplete membership and offer owner-approved revocation before retrying. Never silently create duplicates. |
| Peer installed but the response or first sync was lost | Persisted membership takes priority over in-memory session state. Resume listeners on restart. Match the same device ID and retry sync without enrolling again. |
| Store is unreadable, full or missing its local key | Fail closed. Preserve files, report unavailable and keep local edits pending. Never treat corrupt state as an empty slot. |
| Another account, revocation or restore to a fresh owner | Never reassign an occupied slot automatically. Revocation stops future authorized sync but cannot erase earlier copies. Restoring creates a new account. Require explicit operator archival or removal of the old store before re-enrollment. |
| Hosting is disabled | Stop the hosted process and remove the enrollment route. Preserve files. Document re-enabling and the separate steps for revoking membership and deleting data. |

## Delivery order and release checks

1. **Shared peer runtime.** Extract the listeners and storage checks. Run existing CLI delivery and recovery tests unchanged. Test restart with the same device ID and refusal of a decrypt-capable profile.
2. **Enrollment API and verification.** Add the socket service and session state machine. Test enrollment without login, rejection of a second account after pairing, wrong origin, mismatched keys, elevated grants, expired and replayed requests, concurrent claims, cancellation and failures on both sides of the durable save.
3. **Deployment.** Add Nix options and [flake checks](../flake.nix) for disabled, standalone, hosted and invalid configurations. Verify socket permissions and enrollment through the existing proxy without identity headers. Test a restart and rollback with a populated state directory.
4. **Web integration.** Add discovery and hosted pairing to the storage sheet. Extend [delivery tests](../apps/cli/test/delivery.ts) to pair a fresh owner without a terminal, sync an offline edit, restart the peer, retrieve it on another authorized device and restore with the recovery key. Check that disabled hosting and an occupied peer still offer manual setup. Run `pnpm check`, `pnpm test:delivery`, `pnpm test:offline` and `nix flake check`.
5. **Private deployment trial.** Verify phone-to-host WebRTC over the actual tailnet, including after the browser sleeps. HTTPS success alone does not establish a working data channel. Confirm that server logs and the stored replica contain no plaintext habits or recovery key before enabling the feature for real data.

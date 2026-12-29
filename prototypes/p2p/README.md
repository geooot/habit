# Habit P2P experiment

This is the M2 test harness for [peer-to-peer sync](../../plans/02-sync.md). Run it with synthetic records only. It does not touch the web preview's IndexedDB, run a persistent network service or change the homelab.

## Run

From the repository root with Node 24, pnpm and Chrome available, run

```sh
pnpm install --frozen-lockfile
pnpm check
CHROME="$(command -v google-chrome)" pnpm test:peers
```

The unit tests run as part of `pnpm check`. The second suite opens temporary Chrome contexts, a Vite test page, random loopback-only WebSocket rooms and a short-lived Node child. It uses local ICE candidates without external STUN or TURN. Close the processes to discard the in-memory clients. The test cleans up its filesystem fixture.

## What runs

1. [Signaling](src/signal.ts) matches two sockets on a random path. It forwards SDP offers and answers. Both clients close signaling once the [WebRTC channel](src/channel.ts) opens. Chrome uses its native implementation and Node uses [werift](https://github.com/shinyoshiaki/werift-webrtc).
2. The harness supplies preapproved [device records](test/devices.ts) and pinned public contacts independently of signaling. Both sides require `sync` in the same account before exchanging state vectors. The owner sends a signed, recipient-encrypted invitation on the live data channel. [jose](https://github.com/panva/jose) implements ES256 signatures, ECDH-ES invitation encryption and A256GCM message encryption. Only a device granted `decrypt` provisions application keys. The shared content key exists only on the trusted clients.
3. Each user action appends a signed, encrypted Habit operation to a Yjs array. [State vectors](https://docs.yjs.dev/api/document-updates) let the two [replicas](src/sync.ts) exchange only missing updates. A second exchange of identical state sends a two-byte empty Yjs update each way, plus vectors and framing. Larger deltas travel in chunks. Each update is limited to 1 MiB and each frame to 16,000 ASCII characters in the fixture.
4. Trusted clients [verify and replay](src/replica.ts) the union using a logical clock followed by operation ID. The existing Habit client and domain rules calculate progress. Undo appends a retraction. Competing corrections leave the losing operation in the encrypted journal with its ID flagged for review.
5. The optional homelab process is an ordinary device with `capabilities: ["sync"]`. It uses the same exchange function as Chrome and the CLI. It receives no content invitation. Its local [blob store](src/blob.ts) uses a [filesystem adapter](src/file.ts) that writes a private temporary file, syncs it, atomically replaces the replica and syncs the parent directory. Only then can exchange send a durable acknowledgement. A device's capabilities are independent of its persistence adapter.

## Observations

The x86_64 NixOS run used Node 24.22.3, pnpm 12.9.0 and local Chrome. The [WebRTC suite](test/browser.ts) exercised both modes.

| Trial                                                                         | Observed                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two active Chrome clients, no storage                                         | Direct invitation and initial history transfer. One offline brush each, then 2/2 on both clients. Repeating sync added nothing. Undo on the second client left the first at 1/2.                                                                                                                                                                                     |
| Node sender, no overlapping delivery session with the receiving Chrome client | After initial pairing the direct connection closed. Node logged one brush, synchronized with storage and exited. Chrome remained at 0/2 until a fresh storage instance reopened the replica file and delivered the edit. The goal title, private note and entry ID were absent from a byte search of the file. This byte search only checks those particular values. |

The [unit suite](test/replica.test.ts) covers incorrect invitation recipients and sponsors, concurrent corrections, unauthorized and unreadable events, a lost acknowledgement with a multi-frame update, plaintext records and forbidden Yjs deletion.

## Remaining gates

- This is a single-account, single-epoch experiment. Test contacts and capabilities stand in for verified pairing. The filesystem fixture serializes sessions and assumes one writer per account-scoped blob. There is no cloud object-store integration. There is no authenticated session binding, grant history, revocation, key rotation, account isolation or recovery flow. Do not expose the signaling or storage fixture.
- Clients are in memory. Test atomic persistence of signed edits, identity state, Yjs updates and peer acknowledgements across interruption. Exercise missing dependencies, duplicate IDs, stale snapshots, update validation, resource limits, larger histories and compaction. The prototype reloads all messages and writes a complete encrypted replica blob per exchange.
- Test installed iPhone Safari suspension, storage pressure and upgrades, NAT traversal, Tailscale connectivity, TURN fallback and the actual homelab. The storage peer runs in a separate Node process for each exchange. The download starts after the upload process and the sender exit.
- Keep the production app local-only until trust and durability checks pass. The [earlier PowerSync trial](../../plans/05-sync-prototype.md) remains separate.

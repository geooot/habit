# Running Habit on NixOS

The default Linux package includes the web app, a WebRTC signaling server and the CLI. Run these from the checkout to build and try the package locally.

```sh
nix flake check
nix build
./result/bin/habit --help
./result/bin/habit-server
```

Open `http://127.0.0.1:8787` on the same computer. `nix run .` also starts the server. The default listener is loopback only. For an iPhone, deploy behind a stable HTTPS origin reachable over the tailnet.

## Import on the homelab

In `/etc/nixos/flake.nix`, add a local input alongside the other private flakes. The checkout must be available to the machine evaluating the configuration.

```nix
inputs.habit = {
  url = "git+file:///home/george/.t3/projects/habit";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

Add `inputs.habit.nixosModules.default` to the host's modules list. Keep host-specific configuration in `/etc/nixos/homelab`. A local Git flake includes files tracked by Git. Commit updates here, then use `nix flake update habit` from the host checkout to advance its lock file.

## Serve the PWA and signaling

Both services are disabled by default. The following host module enables just the web app and signaling. Replace the example origin with the exact URL used in Safari, including any nonstandard port and omitting the trailing slash.

```nix
{
  services.habit = {
    enable = true;
    origin = "https://habit.example";
    port = 8787;
  };
}
```

Keep the TLS certificate, Tailscale access rules and Caddy configuration on the host. Reverse proxy the entire HTTPS origin to `127.0.0.1:8787`, including WebSocket upgrades on `/signal/`. For browser MCP, forward the bearer and MCP session headers on `/mcp` to the same process that serves `/signal/agent`. This relay sees tool arguments and results. The module opens no firewall ports. Check that the PWA, service worker and WSS connection work over the tailnet and that other networks cannot reach the origin. Do not log room paths, headers or message bodies at the proxy.

The web process runs as a dynamic user. Its environment uses `HOST`, `PORT` and an optional `ORIGIN`. An optional `services.habit.environmentFile` can supply runtime settings outside the Nix store. Avoid overriding the module's variables there. With no origin configured, the server accepts browser origins over HTTP or HTTPS matching the request host and port. Preserve Host when proxying, or pin the exact external HTTPS origin with `ORIGIN`. Native clients may omit the Origin header. Keep access private because this server has no account login. Treat updates to the web app as sensitive since it supplies code to trusted clients.

Signaling pairs exactly two sockets and forwards one offer and one answer, including ICE candidates in the session descriptions. It retains no journal or messages on disk. Rooms expire after two minutes waiting or two minutes from matching. At most 64 rooms, 240 WebSocket attempts per minute across the instance and 64 KiB per message are allowed. The peers still need a direct network path for WebRTC. HTTPS connectivity alone does not guarantee this. Test the actual devices and networks before relying on sync.

## Hosted storage on a private site

Use this mode for one account on a trusted network. **Anyone who can reach the site can claim an unpaired peer.** There is no login. Keep the site private, then pair it from the owner browser as soon as the service starts.

```nix
{
  services.habit = {
    enable = true;
    origin = "https://habit.example";
    storagePeer.enable = true;
    storagePeer.hosted.enable = true;
  };
}
```

The host must be able to reach its own HTTPS origin and the other devices over WebRTC. Forward the whole site as above, including `/api/storage/` with its original Origin, Content-Type and Authorization headers. Habit forwards only storage status, reservation and cancellation requests to `/run/habit-peer/storage.sock`. No extra public port is needed. The web service can use the socket while only the peer account can open the private profile.

Choose **Settings → Connections → Storage peers → Pair with this site**. Wait for the connection check, then save the recovery key and full peer ID separately. If the first exchange is interrupted, reopen Storage peers and use **Check connection**. If the peer is still empty and Habit reports incomplete membership, revoke that entry in Connections before retrying.

Hosted mode starts without an enrolled profile and resumes from `/var/lib/habit-peer/hosted`. An existing standalone `/var/lib/habit-peer/profile.blob` prevents hosted mode from starting. To switch modes, stop `habit-peer.service` and preserve the old profile and its matching `local.key` together in a private archive outside the service directory. Keep the existing mode if you need the original peer to keep serving.

Disabling hosted mode removes the API and preserves the hosted files. Re-enabling it resumes the same account. Revoking the peer or restoring into a new account does not free the slot. To deliberately start over, first verify a separate backup, stop the peer, archive the entire hosted directory elsewhere with its permissions intact, then restart the service and pair the new owner. No browser action can clear the hosted store.

### Host an existing standalone peer

If the machine already runs a paired sync-only peer, keep both services enabled and set `services.habit.storagePeer.hosted.enable = true;` and `services.habit.storagePeer.hosted.useExistingProfile = true;`. This runs a single peer against the original `/var/lib/habit-peer` directory, preserving the account, device ID, encrypted copy and saved signaling origin. No new site-wide origin setting is needed. A missing profile prevents startup. This mode never allocates a new account.

Use **Storage peers → Check connection** on the original owner device. To return to standalone operation, turn off hosted mode. On hosts with a public reverse proxy and a separate private URL, block `/api/storage/*` on the public proxy to keep peer discovery private.

## Standalone storage peer

Add `services.habit.storagePeer.enable = true;` to the host module to create the separate `habit-peer` account, private directory and systemd unit. It can run independently of the web server. The unit waits for an enrolled profile. After applying the host configuration, pair it interactively with a trusted device.

```sh
sudo -u habit-peer /run/current-system/sw/bin/habit --dir /var/lib/habit-peer \
  pair --server https://habit.example --access sync --label Homelab
```

Enter the device code on the trusted device. Compare the displayed verification values on both devices and confirm only if they match. Verify the grant is sync-only. Then start the service.

```sh
sudo systemctl start habit-peer.service
systemctl status habit-peer.service
```

The unit runs `habit --dir /var/lib/habit-peer serve` and starts on subsequent boots while `profile.blob` exists. Stop the unit before opening that same profile interactively or restoring a backup. Protect the entire directory, including `local.key`, and keep it outside the Nix store. Never give the storage peer a decrypting profile. Keep at least one trusted decrypting device or a separate recovery backup. The storage peer alone cannot restore readable history.

### Recovery over WebRTC

Update and restart the sync-only `habit-peer` service, then use **Settings → Recovery key → Back up now** on the owner. Save the recovery key and full peer ID outside the homelab. The existing `serve` command listens for read-only recovery requests in a separate signaling room. No additional HTTP port, database or owner credential is needed. The peer must stay online for a [storage restore](../README.md#backup-and-recovery).

Restoring creates a new account. To pair that account with the homelab, use a fresh storage profile. Preserve the old directory and its permissions as a separate backup. Never reuse the old keys as the new account's identity.

## Updating dependencies

The package uses the workspace lockfile and the Nixpkgs pnpm fetcher. When updating dependencies, set `pnpmDeps.hash` in `nix/package.nix` to an empty string, build once and copy the reported hash into the expression. Run `nix flake check` again. This builds the runtime package, checks the NixOS options and exercises the server and installed assets.

## OpenTelemetry

For a local collector with an OTLP/HTTP JSON receiver, add the following settings to the host configuration. Include the peer line only when the storage peer is enabled.

```nix
{
  systemd.services.habit.environment.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
  systemd.services.habit-peer.environment.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
}
```

Keep collector credentials out of the Nix store. If needed, supply `OTEL_EXPORTER_OTLP_HEADERS` through a private runtime environment file for each unit. The `services.habit.environmentFile` option applies only to the server. Use `systemd.services.habit-peer.serviceConfig.EnvironmentFile` for the peer.

After deploying, request `/api/storage/status` on a hosted instance and look for both service names in the trace. See [backend observability](../README.md#backend-observability) for metrics and alert suggestions.

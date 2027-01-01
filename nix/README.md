# Running Habit on NixOS

The default Linux package includes the web app, a signaling server with encrypted inboxes and the CLI. Run these from the checkout to build and try the package locally.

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

Keep the TLS certificate, Tailscale access rules and Caddy configuration on the host. Reverse proxy the entire HTTPS origin to `127.0.0.1:8787`, including WebSocket upgrades on `/signal/`. Serve the CLI download and checksum from the same trusted origin as the app. The module opens no firewall ports. Check that the PWA, service worker and WSS connection work over the tailnet and that other networks cannot reach the origin. Do not log room paths, headers or message bodies at the proxy.

The web process runs as a dynamic user. Its environment uses `HOST`, `PORT` and an optional `ORIGIN`. An optional `services.habit.environmentFile` can supply runtime settings outside the Nix store. Avoid overriding the module's variables there. With no origin configured, the server accepts browser origins over HTTP or HTTPS matching the request host and port. Preserve Host when proxying, or pin the exact external HTTPS origin with `ORIGIN`. Native clients may omit the Origin header. Keep access private because this server has no account login. Treat updates to the web app as sensitive since it supplies code to trusted clients.

The server stores mailboxes in `/var/lib/habit/habit-mailbox.sqlite` under the service’s private state directory. Keep this writable across upgrades. Use `HABIT_MAILBOX_PATH` to change the location. Allow at least 29 MiB per HTTPS POST to `/mailbox` at the proxy to accommodate the update, signed directory, vector and request metadata. The server retains the signed public directory, active devices’ signed progress vectors and up to seven days of encrypted journal deltas and receipts. Back up the SQLite database before upgrading. The server migrates existing queued deliveries on startup. Update the server first, then update storage peers and all other clients together. This temporary queue cannot replace a backup. Keep the deployment private.

Allow WebSocket upgrades on `/signal/` and HTTPS POST requests to `/mailbox`. [Pairing](../docs/sync.md#pairing-connectivity) and recovery use two-client rooms that expire after two minutes waiting or two minutes from matching. The server allows at most 64 rooms, 240 WebSocket attempts per minute across the instance and 16 KiB per frame. Paired devices sync independently over HTTPS.

## Standalone storage peer

Set `services.habit.storagePeer.enable = true;` to create a private state directory and run the daemon independently of the web server. The service starts empty and discovers newly paired peers automatically. To pair the default peer, run

```sh
sudo -u habit-peer /run/current-system/sw/bin/habit --dir /var/lib/habit-peer \
  storage pair --server https://habit.example --label Homelab
```

On the owner device, open **Settings → Connections → Pair a device**. Enter the code and verify the request says **Sync only**. Compare the verification text and approve on both devices. Wait for the terminal command to exit, then choose **⋯ → Sync now** next to the paired device. To add another independent account, run

```sh
sudo -u habit-peer habit --dir /var/lib/habit-peer profile create family
sudo -u habit-peer habit --dir /var/lib/habit-peer --profile family storage pair --server https://habit.example
sudo -u habit-peer habit --dir /var/lib/habit-peer --profile family storage status
systemctl status habit-peer.service
```

The service runs `habit --dir /var/lib/habit-peer storage serve --all`. Each sync-only profile uses its saved signaling origin and independent keys. Keep a trusted device with read access or a separate recovery backup.

### Upgrading existing peers

Remove the old `storagePeer.hosted` options and any proxy rules for the retired storage API. The service reads the standalone profile in place as `default` and any previously enrolled `/var/lib/habit-peer/hosted` directory as `hosted`. Both retain their original device IDs. No new pairing is needed. Stop the service before restoring files and preserve each private directory with its matching `local.key` and `profile.blob` outside the Nix store.

### Recovery over the WebSocket relay

Update and restart the sync-only `habit-peer` service, then use **Settings → Recovery key → Back up now** on the owner. Save the recovery key and full peer ID outside the homelab. The existing `serve` command listens for read-only recovery requests in a separate signaling room. No additional HTTP port, database or owner credential is needed. The peer must stay online for a [storage restore](../docs/sync.md#backup-and-recovery).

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

See [backend observability](../docs/observability.md) for metrics and alert suggestions.

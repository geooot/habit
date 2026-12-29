# Running Habit on NixOS

The flake provides a development shell and a disabled-by-default NixOS module. You can import the module now. Enabling it requires a Habit server package, which is still [planned](../plans/README.md).

## Import on the homelab

In `/etc/nixos/flake.nix`, add a local input alongside the other private flakes. The checkout must be available on the machine evaluating the configuration.

```nix
inputs.habit = {
  url = "git+file:///home/george/.t3/projects/habit";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

Add `inputs.habit.nixosModules.default` to the `nixosConfigurations.dosa` modules list. Keep the machine-specific configuration in `/etc/nixos/homelab`. The host lock file pins the app revision. After committing an update here, run `nix flake update habit` from `/etc/nixos` to pick it up.

## Enable once the server is packaged

The planned flake package output is `packages.<system>.default`. Once it exists, a host module can use the following configuration.

```nix
{ inputs, pkgs, ... }:
{
  services.habit = {
    enable = true;
    package = inputs.habit.packages.${pkgs.stdenv.hostPlatform.system}.default;
    port = 8787;
    # Optional. Provision the file separately from the Nix store.
    # environmentFile = "/run/secrets/habit";
  };
}
```

The package must set `meta.mainProgram` and run the HTTP server in the foreground. Serve the built PWA and API on `HOST=127.0.0.1` and `PORT` from systemd. Use the private working directory `/var/lib/habit` for persistent local state. Reserve `HOST` and `PORT` for the module when creating the environment file.

Keep Caddy, Tailscale access rules and certificates in the host configuration. Route a stable, tailnet-only HTTPS origin to `127.0.0.1:8787`. The module opens no firewall ports and configures no public virtual hosts. Verify tailnet access and denial from outside it before enrolling a passkey.

The planned signaling service only forwards WebRTC session descriptions and ICE candidates. Provide WSS on the private origin. Run the optional storage peer as a regular device granted only `sync`. Give its process a transport identity and a private directory for opaque replica files. Use one writer per blob. No database service is required. Test WebRTC connectivity and TURN fallback separately from the HTTPS proxy. Protect replica files and backups separately. Keep group secrets, device private keys and recovery material on trusted clients, outside the server and Nix store. A storage peer backup alone cannot restore readable history. Treat PWA deployment access as sensitive because the host supplies client code.

The module covers the Habit process. The [P2P test harness](../prototypes/p2p/README.md) is for local use only. No production storage or signaling service is packaged yet. Keep the optional Lose It! client independently deployable.

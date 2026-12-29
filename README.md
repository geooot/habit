<img src="assets/icon.svg" width="64" height="64" alt="">

# habit

Created in [T3 Code](https://t3.codes).

[Implementation plan](plans/README.md) · [Data model](plans/01-data-model.md)

## Nix

Run `nix develop` for Node.js and pnpm, or `nix flake check` to check the NixOS module. The flake targets x86_64 and aarch64 Linux.

The [homelab guide](nix/README.md) describes how to import the module. The Habit server still needs to be implemented and packaged before the service can run.

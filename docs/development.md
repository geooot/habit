# Development

Follow the [local setup instructions](../README.md#run-locally) to install dependencies.

- `pnpm dev` runs Vite with hot reload. `pnpm preview` serves the built PWA alone. Use `pnpm start` for pairing and mailbox sync.
- `pnpm check` checks formatting, lint, types, unit tests and builds. `pnpm format` applies formatting.
- `CHROME="$(command -v google-chrome)" pnpm test:offline` tests first launch, responsive layouts, mobile forms, metrics, calendar navigation, offline restarts and encrypted storage migration.
- `CHROME="$(command -v google-chrome)" pnpm test:delivery` pairs real browser and CLI processes, restarts a sync-only peer, verifies asynchronous delivery in both directions, checks that conflicting offline edits converge, and exercises temporary agent expiry and disconnection with the downloadable CLI.
- `CHROME="$(command -v google-chrome)" pnpm test:peers` runs the earlier [isolated experiment](../prototypes/p2p/README.md).
- `nix flake check` and `nix build` check the NixOS module and build the runtime package. The flake targets x86_64 and aarch64 Linux.

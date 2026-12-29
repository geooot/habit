<img src="assets/icon.svg" width="64" height="64" alt="">

# Habit

A local-first habit tracker for daily routines and flexible weekly goals.

[Implementation plan](plans/README.md) · [Data model](plans/01-data-model.md) · [Milestones](plans/06-milestones.md)

## Try the local preview

Use Node 24 and pnpm 12, available through `nix develop` on Linux.

```sh
pnpm install --frozen-lockfile
pnpm preview
```

Open the localhost URL printed by Vite. Create **Brush teeth** with a target of two per day. Tap + once, then open the task to add a second check-in with difficulty and notes. Undo one check-in and reopen the app offline. The day ring should show half progress. A weekly goal uses the separate week indicator. Pull down on the day list to expand the month.

This preview encrypts the local profile and change journal in IndexedDB. It upgrades earlier plaintext records on first open. The non-extractable key stays in the same browser profile, so code running on the app origin can use it. Keep using the same browser and origin. Clearing site data removes the records. **There is no backup, account recovery or device sync yet.** Use test data. The offline shell requires localhost or HTTPS and a successful first load of the production build. The older [design prototype](plans/habit.html) has additional simulated screens.

## Development

- `pnpm dev` runs the Solid 2 app with Vite hot reload. The service worker is only registered in production builds.
- `pnpm check` checks formatting, lint, types and unit tests, then builds all three packages. Run `pnpm format` to apply formatting.
- `CHROME="$(command -v google-chrome)" pnpm test:offline` builds the app and runs a mobile viewport test in a temporary Chrome profile. It stops the server, restarts Chrome offline and crosses local midnight.
- `packages/domain` validates revisions and entries, generates calendar windows and computes tasks, scores and metric histories. `packages/client` creates local operations and replays them. `apps/web` contains the mobile UI and disposable storage adapter.

The builder currently exposes daily and weekly check-in counts. The shared model also supports selected weekdays, intervals, typed metrics, repeated rows and aggregate targets. The [sync design](plans/02-sync.md) calls for end-to-end encryption with client-managed keys. No cross-device key exchange or relay is implemented yet. The earlier plaintext [PowerSync experiment](prototypes/sync/) remains a separate workspace pending [device and recovery trials](plans/05-sync-prototype.md#remaining-gates).

## Nix

Run `nix flake check` to check the NixOS module. The flake targets x86_64 and aarch64 Linux.

The [homelab guide](nix/README.md) describes how to import the module. The Habit server still needs to be implemented and packaged before the service can run.

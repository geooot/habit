<!-- Icon adapted with AI from the public-domain Sisyphus after Ribera, Museo del Prado. https://commons.wikimedia.org/wiki/File:S%C3%ADsifo,_copia_del_original_de_Jos%C3%A9_de_Ribera_(Museo_del_Prado).jpg -->
<img src="apps/web/public/icon-192.png" width="64" height="64" alt="">

# Habit

Habit is an offline habit tracker. Set a schedule, see what’s due today, and log a check-in or a measurement. For a weekly goal like “walk for 120 minutes,” every walk counts toward the same total, whichever days you go.

Your history lives in your browser. You can use Habit on one device or pair devices over an end-to-end encrypted WebSocket session. Encrypted changes sync through HTTPS inboxes, so devices can come online at different times.

## Run locally

Use Node.js 24 and pnpm 12. On Linux, `nix develop` provides both.

```sh
pnpm install --frozen-lockfile
pnpm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). Choose **Get started** → **Continue to Habit** → **Create goal**. After the first load, the app works offline.

Keep using the same browser profile and address. Clearing site data can erase your history. **Settings → Backup & recovery → Export backup** saves a readable JSON file. Keep it private.

Sync and recovery are experimental. If you use a storage peer, save the owner’s recovery key and the full peer ID outside Habit.

## Guides

- [Goal examples](docs/goals.md) cover daily check-ins, weekly totals, and workout sets.
- [Device sync and recovery](docs/sync.md) covers pairing, CLI commands, storage peers, and restoring backups.
- [Agent access](docs/agents.md) covers temporary CLI devices and persistent stdio MCP access.
- [NixOS deployment](nix/README.md) shows how to serve Habit over HTTPS for a phone.

## Development

Run `pnpm dev` for hot reload or `pnpm start` for the built app with pairing and encrypted inboxes. Run `pnpm check` for formatting, lint, types, tests, and builds.

[Browser tests and builds](docs/development.md) · [Data model](plans/01-data-model.md) · [Project plans](plans/README.md) · [OpenTelemetry](docs/observability.md)

## License

[MIT](LICENSE)

# Create goals with an agent

The web build bundles the CLI with esbuild and publishes it at `/habit.mjs`, with a SHA-256 checksum at `/habit.mjs.sha256`. Neither file is precached on phones. The [agent guide](../apps/server/src/llms.ts) at `/llms.txt` uses the configured public origin or the validated request host. The agent needs Node.js 24+, a private working directory, a persistent terminal, HTTPS and secure WebSockets to the Habit origin. Pairing uses a [short-lived encrypted session](sync.md#pairing-connectivity). Once paired, the agent only needs HTTPS to sync.

1. Choose **Get started → Set up with your agent** or **Settings → Connections → Agent access** on the owner browser. Copy the prompt to a trusted agent. It contains public download instructions and no account credential.
2. The agent downloads the CLI, checks the digest and runs `pair --kind agent` in the foreground. The first JSON line on stdout contains `code` as soon as the pairing connection opens. The agent introduces the Habit pairing code, puts the code alone in a code block and explains how to approve the connection. It keeps other JSON fields private and leaves the terminal running. Use **I have a code**, enter the code and select **Review device**. Review the agent name, permissions and duration, then tap **Approve agent**. Keep Habit open until pairing finishes. The CLI requires no stdin. Wait for `{"status":"paired","synchronized":true}` and exit 0 before issuing other commands. A code lasts about two minutes and is valid for one attempt.
3. Temporary agents request one hour by default. You can shorten that before approving. Read, log and edit access all share your full history, including notes. **Only pair an agent you trust with a copy of your data.**
4. During setup, Habit shows the agent’s permissions and when access ends. Switch back to chat to plan your goals. Return to preview incoming goals or tap **Continue to Habit**.
5. Once paired, the agent can use `goals`, `due`, `create-goal`, `update-goal` and `log` with `--json` while Habit is closed. Use unique keys and identical inputs on retries. Run `sync --owner` after each batch. A successful upload lets the agent exit. A positive `pending` count means local changes remain. `awaitingOwner: true` means the phone still needs to confirm receipt. You can keep planning and editing in chat. The agent checks for signed receipts with `sync --owner` and only needs to remind you once if changes are still queued near expiry or when you finish. Open Habit before access ends to collect them. To sync immediately, choose **⋯ → Sync now** beside the agent in **Settings → Paired devices**. `sync --status` reports the last known state offline.
6. **Disconnect** revokes the displayed agent. Settings lists all paired devices. Expiry blocks future sync and the owner rotates content keys when it processes the expiry. Neither expiry nor revocation can erase prior copies. Reuse the same profile for follow-up edits. Discard it after delivery and disconnection or expiry.

For shells that support detached workers, `pair --kind agent --background` remains available. It returns `code`, `pid` and a private `log` path. Check that log for `Paired and synchronized`. Some sandboxes kill detached workers when the starting shell exits. Use foreground pairing there.

The checksum detects a damaged download. It comes from the same site as the CLI, so the site must be trusted. Update all peers before using temporary memberships. Older clients with strict membership validation cannot parse the new fields.

Use `update-goal` to change a goal. Names, emoji and preferred times change immediately. You can edit unused goals and upcoming changes in place. The same [goal editing rules](goals.md#edit-a-goal) apply to `habit_update_goal` over stdio. To cancel a scheduled change, supply only the goal ID, a fresh key and `cancelUpcoming: true`.

## Optional persistent stdio peer

For a trusted computer with a local MCP host, you can instead pair a separate persistent device. **Edit access lets the paired device read your full history and change goals and entries.** Run this privately after building Habit. Substitute your own Habit origin.

```sh
node apps/cli/dist/main.js mcp pair --server http://127.0.0.1:8787 --access edit
```

Choose **Pair a device** in Settings. Scan the QR or enter the code, compare the verification text and approve on both devices. Keep codes out of chat. Pairing uses a separate profile at `~/.local/share/habit-mcp`. Use the same OS user and profile when launching the stdio server. Here’s an example MCP host configuration for a source build.

```json
{
  "mcpServers": {
    "habit": { "command": "node", "args": ["/absolute/path/to/habit/apps/cli/dist/main.js", "mcp", "serve"] }
  }
}
```

The agent can call `habit_sync` before reading and after saving, `habit_goals` and `habit_due` to inspect rules and tasks, `habit_create_goal` and `habit_update_goal` to configure goals and `habit_log` for check-ins and measurements. Writes save locally until synced. Use one unique key per write and reuse it on retries. Review results in Day. Revoke the device in Settings to block future sync. Previously shared data stays on that device.

## CLI alternative

```sh
pnpm habit --dir "$HOME/.local/share/habit-agent" pair --server http://127.0.0.1:8787 --access edit --label Agent --kind agent --duration 1h
pnpm habit --dir "$HOME/.local/share/habit-agent" create-goal --title "Morning walk" --repeat weekly --target 3 --key morning-walk
```

Use `daily` or `weekly` and a positive whole number of check-ins. The start date defaults to today in the account time zone. Optional flags include `--date YYYY-MM-DD` and `--emoji`. Reuse the same key for retries only. Goals save locally. Run `sync --owner` with the same CLI profile to queue them. Check Day in Habit.

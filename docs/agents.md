# Create goals with an agent

Choose **Start fresh** and copy the setup prompt to a trusted agent. It points to [the connection guide](../apps/server/src/llms.ts) at `/llms.txt` on this Habit server. The guide includes the full MCP URL using `ORIGIN` when configured, otherwise the validated request host with HTTP for loopback and HTTPS elsewhere. The prompt includes the MCP URL and a temporary bearer code. Paste it only into a trusted agent because the code may remain in chat history.

1. Choose **Start fresh** or open **Settings → Connections → Agent access** on the owner browser. Habit requests a pairing code automatically.
2. Select **Copy setup prompt** and paste it into your agent. An agent that can use Streamable HTTP MCP directly can connect from the prompt. For clients requiring manual configuration, Settings also shows the endpoint and bearer token under **Manual MCP setup**. Use HTTPS or same-machine loopback. The agent must be able to reach this server.
3. Return to the same browser and approve the bottom sheet within 30 minutes of generating the code. Closing or reloading Habit preserves the code and any pending approval. The client name is self-reported. Each code authorizes one MCP session. Both the bearer code and the session header are required after initialization.
4. Agree on goals with the agent and check the results in Day. You can close Habit and keep prompting the same MCP session from your phone. Reopen Habit in the original browser to apply queued changes. Select **Disconnect** above the navigation bar or disconnect in Settings when finished. Access ends 30 minutes after approval. Disconnect, expiry or server restart discards pending work.

The agent can read goal rules and task progress (`habit_goals`, `habit_due`), create goals (`habit_create_goal`), schedule partial revisions (`habit_update_goal`) and log check-ins, readings or repeated rows (`habit_log`). Approval grants all five tools for the session. Goals support weekdays, intervals, independent items and typed fields, including time or calorie totals. Edits preserve history and take effect after today and any previous revision, on a Monday for changes involving weekly schedules. The browser saves writes directly and syncs with paired devices as usual. Use unique keys per write and reuse them for retries.

**Trust the signaling server and the agent.** The server sees tool arguments and results in transit. It holds the routing credential and session in memory and receives no store keys. The server can hold up to eight pending calls per session. Reads wait for the browser and may time out. A write marked `queued: true` still needs to be saved. Retry with identical inputs after reconnecting to verify it. The browser stores a separate encrypted resume credential. It connects via `/signal/agent` and `/signal/agent/resume`. Route both and `/mcp` to the same process and forward the Authorization and MCP session headers. Avoid logging these headers or bodies.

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

Keep Habit visible on the owner device with automatic sync enabled. The agent can call `habit_sync` before reading and after saving, `habit_goals` and `habit_due` to inspect rules and tasks, `habit_create_goal` and `habit_update_goal` to configure goals and `habit_log` for check-ins and measurements. Writes save locally until synced. Use one unique key per write and reuse it on retries. Review results in Day. Revoke the device in Settings to block future sync. Previously shared data stays on that device.

## CLI alternative

```sh
pnpm habit --dir "$HOME/.local/share/habit-agent" pair --server http://127.0.0.1:8787 --access edit --label Agent
pnpm habit --dir "$HOME/.local/share/habit-agent" create-goal --title "Morning walk" --repeat weekly --target 3 --key morning-walk
```

Use `daily` or `weekly` and a positive whole number of check-ins. The start date defaults to today in the account time zone. Optional flags include `--date YYYY-MM-DD` and `--emoji`. Reuse the same key for retries only. Goals save locally. To deliver them, select **Listen for a connection** in Settings, then use `devices` and `sync --peer DEVICE_ID` with the same CLI profile. Check Day in Habit.

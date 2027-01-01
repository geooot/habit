#!/usr/bin/env node
import { startTelemetry } from '@habit/telemetry'
import { fork } from 'node:child_process'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { profiles, serveAll } from './profiles.ts'
import { createInterface } from 'node:readline/promises'
import { checkStorage, listenForPeers, syncOwner } from './listeners.ts'
import encodeQR from 'qr'
import {
  connect,
  syncMailbox,
  deliveryStatus,
  requireCapability,
  enroll,
  enrollment,
  member,
  pairingCode,
  pairingQR,
  type Access,
  type Installation,
} from '@habit/client'
import { tools, summary } from '@habit/client/tools'
import { actions } from '@habit/client/actions'
import { openStore, readStore, privateDirectory } from './store.ts'

const help = `habit [--dir DIRECTORY] [--profile NAME] COMMAND
  profile list | create NAME | switch NAME
  pair --server https://habit.example --access sync|read|log|edit --label NAME [--kind agent] [--duration 1h]
  pair --kind agent               Print JSON code, wait without stdin, then print JSON sync result
  pair --kind agent --background  Detach and return JSON with code, worker PID and private log path
  sync --owner                    Exchange encrypted updates through the account mailbox
  sync --status                   Show last known queue and delivery status
  goals | due | create-goal | update-goal | log --json JSON   Structured input and output
  storage pair --server ORIGIN [--label NAME]   Pair a sync-only peer and exit
  storage status                 Show the selected peer and last sync
  storage serve [--all]          Listen for one or all enrolled storage profiles
  storage --server ORIGIN [--label NAME]   Pair a sync-only peer and serve it, or resume its profile
  mcp pair --server ORIGIN [--access read|log|edit] [--label NAME]
                                  Pair a separate agent profile interactively
  mcp serve                       Start the paired stdio MCP server
  devices                         List paired device IDs and capabilities
  serve                           Check the inbox and serve read-only storage recovery
  sync --peer ID                  Sync changes and request a fresh receipt from this peer
  due [--date YYYY-MM-DD]         Read local progress as JSON
  create-goal --title NAME --repeat daily|weekly --target COUNT --key ID [--emoji EMOJI] [--date YYYY-MM-DD]
                                  Create a check-in goal offline (edit access)
  log --item ID --key ID [--date YYYY-MM-DD]   Log a simple check offline`
// Start a separate process group. Shell runners can reap their entire group
// on exit even when a job ignores SIGHUP. Never leave a pipe to the shell open.
async function backgroundPair(path: string) {
  const log = join(await privateDirectory(path), 'pair-' + crypto.randomUUID() + '.log')
  const file = await open(log, 'wx', 0o600)
  try {
    const child = fork(
      process.argv[1],
      process.argv.slice(2).filter((arg) => arg !== '--background'),
      {
        detached: true,
        env: { ...process.env, HABIT_PAIR_WORKER: '1' },
        stdio: ['ignore', file.fd, file.fd, 'ipc'],
      },
    )
    const code = await new Promise<string>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', () => reject(new Error('Pairing failed to start. Check ' + log)))
      child.once('message', (message) => resolve(String(message)))
    })
    child.disconnect()
    child.unref()
    console.log(JSON.stringify({ code, pid: child.pid, log }))
  } finally {
    await file.close()
  }
}

async function main() {
  process.umask(0o077)
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      kind: { type: 'string' },
      status: { type: 'boolean' },
      background: { type: 'boolean' },
      duration: { type: 'string' },
      json: { type: 'string' },
      owner: { type: 'boolean' },
      profile: { type: 'string' },
      all: { type: 'boolean' },
      dir: { type: 'string' },
      server: { type: 'string' },
      access: { type: 'string' },
      label: { type: 'string' },
      peer: { type: 'string' },
      date: { type: 'string' },
      key: { type: 'string' },
      item: { type: 'string' },
      title: { type: 'string' },
      repeat: { type: 'string' },
      target: { type: 'string' },
      emoji: { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  const mcp = positionals[0] === 'mcp'
  const command = positionals[mcp ? 1 : 0]
  if (values.help || !command) {
    console.log(help)
    return
  }
  if (mcp && (positionals.length !== 2 || !['pair', 'serve'].includes(command))) throw new Error(help)
  const storage = command === 'storage'
  const action = storage ? positionals[1] : undefined
  if (storage && (positionals.length > 2 || (action && !['pair', 'status', 'serve'].includes(action))))
    throw new Error(help)
  if (values.all && (action !== 'serve' || values.profile || values.server))
    throw new Error('Use storage serve --all without --profile or --server.')
  if (storage && values.access && values.access !== 'sync')
    throw new Error('Storage requires sync-only access.')
  if (values.kind !== undefined && values.kind !== 'agent') throw new Error('Expected --kind agent')
  if (values.kind && values.access === 'sync')
    throw new Error('Agent devices require read, log or edit access.')
  if ((values.kind || values.duration !== undefined) && command !== 'pair')
    throw new Error('Device terms require pair')
  if (values.status && (command !== 'sync' || values.owner || values.peer))
    throw new Error('Use sync --status on its own.')
  if (values.owner && (command !== 'sync' || values.peer))
    throw new Error('Use sync --owner or sync --peer ID')
  if (values.background && (command !== 'pair' || values.kind !== 'agent' || mcp))
    throw new Error('Use --background with pair --kind agent.')
  const registry = await profiles(values.dir)
  if (command === 'profile') return registry.manage(positionals.slice(1))
  const name = values.all ? undefined : await registry.select(values.profile)
  const path = name && registry.path(name, storage ? 'storage' : mcp ? 'mcp' : 'cli')
  if (values.background) return backgroundPair(path!)
  if (values.status) {
    const data = await readStore(path!)
    if (!data) throw new Error('No paired profile.')
    return console.log(JSON.stringify(deliveryStatus(data.state)))
  }
  if (action === 'status') {
    const data = await readStore(path!)
    if (data) checkStorage(data.state)
    console.log(
      JSON.stringify({
        profile: name,
        paired: !!data,
        server: data?.server,
        deviceId: data?.state.profile.deviceId,
        lastSync: data?.state.lastSync,
      }),
    )
    return
  }
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  process.once('SIGTERM', () => stop.abort())
  const telemetry = storage || (!mcp && command === 'serve') ? await startTelemetry('habit-peer') : undefined
  let store: Awaited<ReturnType<typeof openStore>> | undefined
  try {
    if (values.all) return await serveAll(registry, stop.signal, telemetry)
    const opened = await openStore(path!)
    store = opened
    if (action === 'serve' && !store.data) throw new Error('Pair first with storage pair --server ORIGIN.')
    const server = store.data?.server ?? values.server
    if (mcp && !store.data && command === 'serve')
      throw new Error('Pair first with habit mcp pair --server ORIGIN --access edit.')
    if (!server)
      throw new Error(
        storage
          ? 'Specify --server with the Habit server origin.'
          : 'Pair first using --server and --access.',
      )
    if (storage && values.server && new URL(server).origin !== new URL(values.server).origin)
      throw new Error(
        'This storage profile already uses a different server. Run storage without --server to resume it or choose a fresh --dir.',
      )
    let state = store.data?.state
    async function persist(next: Installation) {
      if (storage) checkStorage(next)
      await opened.save({ server: server!, state: next })
      state = next
    }
    if (command === 'pair' || action === 'pair' || (storage && !state)) {
      if (state) throw new Error('Already paired. Use another profile directory to keep this one.')
      const access = storage ? 'sync' : (values.access ?? 'read')
      if (!['sync', 'read', 'log', 'edit'].includes(access))
        throw new Error('Choose sync, read, log or edit access.')
      if (mcp && access === 'sync') throw new Error('MCP requires read, log or edit access.')
      const kind = values.kind
      const duration = values.duration ?? (kind ? '1h' : undefined)
      if (duration !== undefined && !/^[1-9]\d*[mh]$/.test(duration))
        throw new Error('Use --duration 30m or 1h')
      const durationMinutes = duration
        ? Number(duration.slice(0, -1)) * (duration.endsWith('h') ? 60 : 1)
        : undefined
      const keys = await enrollment(
        values.label ?? (storage ? 'Homelab' : mcp || kind ? 'Habit agent' : 'Habit CLI'),
        access as Access,
        { kind, durationMinutes },
      )
      const code = pairingCode()
      // The launcher disconnects its IPC channel as soon as it has the code.
      // Keep the output mode fixed so a worker never logs the device code.
      const worker = process.env.HABIT_PAIR_WORKER === '1'
      let link: Awaited<ReturnType<typeof connect>> | undefined
      try {
        link = await connect(server, code, false, stop.signal, 120000, () => {
          if (kind === 'agent') {
            if (worker) process.send?.(code)
            else console.log(JSON.stringify({ code }))
            return
          }
          if (process.stderr.isTTY && process.stderr.columns >= 74)
            console.error(encodeQR(pairingQR(code), 'term', { border: 4 }))
          console.error('Device code ' + code)
        })
        state = await enroll(
          keys,
          link,
          async (details) => {
            console.error('Compare on both devices: ' + details.comparison)
            const prompt = createInterface({ input: process.stdin, output: process.stderr })
            try {
              return (
                (
                  await prompt.question('Match? Type yes to pair: ', {
                    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(105000)]),
                  })
                ).trim() === 'yes'
              )
            } finally {
              prompt.close()
            }
          },
          persist,
          code,
        )
        state = await syncMailbox(
          server,
          state,
          persist,
          AbortSignal.any([stop.signal, AbortSignal.timeout(25000)]),
        )
        if (kind === 'agent' && !worker) console.log(JSON.stringify({ status: 'paired', synchronized: true }))
        else console.log('Paired and synchronized')
      } finally {
        link?.close()
      }
      if (!storage || action === 'pair') return
    }
    if (!state) throw new Error('No paired profile.')
    if (storage) checkStorage(state)
    if (mcp) {
      if (!state.profile.secret) throw new Error('This device can sync encrypted records only.')
      const { serve } = await import('./mcp.ts')
      await serve(server, () => state!, persist, stop)
      return
    }
    if (command === 'devices') {
      console.log(JSON.stringify(state.profile.members.map((m) => ({ ...m.device, label: m.label }))))
      return
    }
    if (command === 'sync' && values.owner) {
      const result = await syncOwner(
        server,
        state,
        persist,
        AbortSignal.any([stop.signal, AbortSignal.timeout(25000)]),
      )
      return console.log(JSON.stringify(result))
    }
    if (storage || command === 'serve' || command === 'sync') {
      if (command === 'sync') {
        if (values.peer)
          requireCapability(member(state.profile, values.peer).device, state.profile.accountId, 'sync')
        const next = await syncMailbox(
          server,
          state,
          persist,
          AbortSignal.any([stop.signal, AbortSignal.timeout(25000)]),
          values.peer,
        )
        return console.log(JSON.stringify(deliveryStatus(next)))
      }
      await listenForPeers(server, () => state!, persist, stop.signal, telemetry)
      return
    }
    if (values.json !== undefined || command === 'goals' || command === 'update-goal') {
      const input = values.json === undefined ? { date: values.date } : JSON.parse(values.json)
      const local = (date?: string) => actions(state!, persist, date)
      switch (command) {
        case 'goals':
          return console.log(
            JSON.stringify((await local(tools.habit_goals.inputSchema.parse(input).date)).goals()),
          )
        case 'due': {
          const { daily, weekly, ...status } = (
            await local(tools.habit_due.inputSchema.parse(input).date)
          ).due()
          return console.log(
            JSON.stringify({ ...status, daily: daily.map(summary), weekly: weekly.map(summary) }),
          )
        }
        case 'create-goal': {
          const goal = tools.habit_create_goal.inputSchema.parse(input)
          return console.log(JSON.stringify(await (await local(goal.date)).create(goal)))
        }
        case 'update-goal':
          return console.log(
            JSON.stringify(await (await local()).update(tools.habit_update_goal.inputSchema.parse(input))),
          )
        case 'log': {
          const log = tools.habit_log.inputSchema.parse(input)
          return console.log(JSON.stringify(await (await local(log.date)).log(log)))
        }
        default:
          throw new Error(help)
      }
    }
    const local = await actions(state, persist, values.date)
    if (command === 'create-goal') {
      const { repeat, emoji, date, key } = values
      const title = values.title?.trim()
      const target = Number(values.target)
      if (!title || !key?.trim()) throw new Error('Supply both --title and --key.')
      if (repeat !== 'daily' && repeat !== 'weekly') throw new Error('Choose --repeat daily or weekly.')
      if (!Number.isSafeInteger(target) || target < 1)
        throw new Error('Supply a positive whole number of check-ins for --target.')
      return console.log(JSON.stringify(await local.create({ title, repeat, target, emoji, date, key })))
    }
    if (command === 'due') return console.log(JSON.stringify(local.due()))
    if (command === 'log') {
      if (!values.item || !values.key?.trim()) throw new Error('Supply both --key and --item.')
      return console.log(
        JSON.stringify(await local.log({ itemId: values.item, key: values.key, date: values.date })),
      )
    }
    throw new Error(help)
  } finally {
    store?.close()
    await telemetry?.shutdown()
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Habit failed')
  process.exitCode = 1
})

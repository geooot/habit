#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { installPolyfill } from 'werift/polyfill/dom'
import encodeQR from 'qr'
import {
  connect,
  enroll,
  enrollment,
  member,
  pairingCode,
  pairingQR,
  pairingRoom,
  requireCapability,
  recoveryRoom,
  serveBackup,
  synchronize,
  type Access,
  type Installation,
} from '@habit/client'
import { actions } from '@habit/client/actions'
import { openStore } from './store.ts'

const help = `habit [--dir DIRECTORY] COMMAND
  pair --server https://habit.example --access sync|read|log|edit --label NAME
  storage --server ORIGIN [--label NAME]   Pair a sync-only peer and serve it, or resume its profile
  mcp pair --server ORIGIN [--access read|log|edit] [--label NAME]
                                  Pair a separate agent profile interactively
  mcp serve                       Start the paired stdio MCP server
  devices                         List paired device IDs and capabilities
  serve                           Serve sync and read-only storage recovery over WebRTC
  sync --peer ID                  Connect to one listening device
  due [--date YYYY-MM-DD]         Read local progress as JSON
  create-goal --title NAME --repeat daily|weekly --target COUNT --key ID [--emoji EMOJI] [--date YYYY-MM-DD]
                                  Create a check-in goal offline (edit access)
  log --item ID --key ID [--date YYYY-MM-DD]   Log a simple check offline`
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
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
  if (storage && values.access && values.access !== 'sync')
    throw new Error('Storage requires sync-only access.')
  const store = await openStore(
    values.dir ?? join(homedir(), '.local', 'share', storage ? 'habit-storage' : mcp ? 'habit-mcp' : 'habit'),
  )
  const uninstall = installPolyfill({
    mediaRegister: [],
    peerConnectionConfig: {
      iceServers: [],
      iceUseDefaultStunServer: false,
      iceAdditionalHostAddresses: ['127.0.0.1'],
    },
  })
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  process.once('SIGTERM', () => stop.abort())
  try {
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
      await store.save({ server: server!, state: next })
      state = next
    }
    if (command === 'pair' || (storage && !state)) {
      if (state) throw new Error('Already paired. Use another profile directory to keep this one.')
      const access = storage ? 'sync' : (values.access ?? 'read')
      if (!['sync', 'read', 'log', 'edit'].includes(access))
        throw new Error('Choose sync, read, log or edit access.')
      if (mcp && access === 'sync') throw new Error('MCP requires read, log or edit access.')
      const keys = await enrollment(
        values.label ?? (storage ? 'Homelab' : mcp ? 'Habit agent' : 'Habit CLI'),
        access as Access,
      )
      const code = pairingCode()
      const linkPromise = connect(server, await pairingRoom(code), false, stop.signal, 120000)
      if (process.stderr.isTTY && process.stderr.columns >= 74)
        console.error(encodeQR(pairingQR(code), 'term', { border: 4 }))
      console.error('Device code ' + code)
      const link = await linkPromise
      try {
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
        )
        console.log('Paired and synchronized')
      } finally {
        link.close()
      }
      if (!storage) return
    }
    if (!state) throw new Error('No paired profile.')
    if (storage) {
      const device = member(state.profile).device
      requireCapability(device, state.profile.accountId, 'sync')
      if (device.capabilities.length !== 1 || state.profile.secret)
        throw new Error('Use a separate sync-only profile for storage.')
    }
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
    if (storage || command === 'serve' || command === 'sync') {
      const target = command === 'sync' ? values.peer : undefined
      if (command === 'sync' && !target) throw new Error('Specify --peer with a device ID.')
      if (target) member(state.profile, target)
      // Keep recovery separate from replication. An interrupted download can
      // neither write a replica nor block a normal sync connection.
      async function recoveryListener(origin: string, room: string) {
        while (!stop.signal.aborted) {
          try {
            const link = await connect(origin, room, false, stop.signal, 60000)
            try {
              await serveBackup(state!, link)
            } finally {
              link.close()
            }
          } catch {
            if (!stop.signal.aborted) await delay(500)
          }
        }
      }
      if (!target) {
        if (!member(state.profile).device.capabilities.includes('decrypt'))
          void recoveryListener(server, recoveryRoom(state.profile.deviceId))
        console.error('Listening as ' + state.profile.deviceId)
      }
      do {
        try {
          const link = await connect(
            server,
            target ?? state!.profile.deviceId,
            !!target,
            stop.signal,
            target ? 15000 : 60000,
          )
          try {
            await synchronize(state!, link, persist, target)
            console.log('Synchronized')
          } finally {
            link.close()
          }
        } catch (error) {
          if (stop.signal.aborted) break
          if (target) throw error
          console.error('Waiting for a peer. Retrying.')
          await delay(1000)
        }
      } while (!target && !stop.signal.aborted)
      return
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
    uninstall()
    store.close()
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Habit failed')
  process.exitCode = 1
})

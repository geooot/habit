#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { installPolyfill } from 'werift/polyfill/dom'
import encodeQR from 'qr'
import {
  addLocal,
  connect,
  createCountGoal,
  dayView,
  enroll,
  enrollment,
  localDate,
  logCheck,
  member,
  pairingCode,
  pairingQR,
  pairingRoom,
  projectPeer,
  requireCapability,
  recoveryRoom,
  serveBackup,
  synchronize,
  type Access,
  type Installation,
} from '@habit/client'
import { openStore } from './store.ts'

const help = `habit [--dir DIRECTORY] COMMAND
  pair --server https://habit.example --access sync|read|log|edit --label NAME
  storage --server ORIGIN [--label NAME]   Pair a sync-only peer and serve it, or resume its profile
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
  const [command] = positionals
  if (values.help || !command) {
    console.log(help)
    return
  }
  const storage = command === 'storage'
  if (storage && values.access && values.access !== 'sync')
    throw new Error('Storage requires sync-only access.')
  const store = await openStore(
    values.dir ?? join(homedir(), '.local', 'share', storage ? 'habit-storage' : 'habit'),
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
      const keys = await enrollment(values.label ?? (storage ? 'Homelab' : 'Habit CLI'), access as Access)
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
    if (!state.profile.secret) throw new Error('This device can sync encrypted records only.')
    const projection = await projectPeer(state.peer, state.profile)
    const { snapshot } = projection
    const date = values.date ?? localDate(new Date().toISOString(), snapshot.timeZone)
    if (command === 'create-goal') {
      requireCapability(member(state.profile).device, snapshot.accountId, 'goals')
      const title = values.title?.trim()
      const target = Number(values.target)
      const emoji = values.emoji ?? '🎯'
      if (!title || !values.key?.trim()) throw new Error('Supply both --title and --key.')
      if (values.repeat !== 'daily' && values.repeat !== 'weekly')
        throw new Error('Choose --repeat daily or weekly.')
      if (!Number.isSafeInteger(target) || target < 1)
        throw new Error('Supply a positive whole number of check-ins for --target.')
      const weekly = values.repeat === 'weekly'
      const id = state.profile.deviceId + '/' + values.key
      const existing = projection.operations.find((o) => o.id === id)
      let revision
      if (existing) {
        const original = existing.change.kind === 'revision' && existing.change.revision
        const test = original && original.items[0].target.test
        if (
          !original ||
          !test ||
          test.op !== 'atLeast' ||
          test.value !== target ||
          original.title !== title ||
          original.emoji !== emoji ||
          (original.schedule.kind === 'week') !== weekly ||
          (values.date !== undefined && original.effectiveFrom !== date)
        )
          throw new Error('Key already used with different input.')
        revision = original
      } else {
        const next = createCountGoal(snapshot, { title, emoji, target, start: date, weekly })
        const operation = { ...next.lastOperation!, id }
        revision = next.revisions.at(-1)!
        const peer = await addLocal(state.peer, state.profile, operation)
        await persist({ ...state, peer, pending: [...state.pending, id] })
      }
      console.log(
        JSON.stringify({
          id,
          goalId: revision.goalId,
          itemId: revision.items[0].itemId,
          pending: state.pending.includes(id),
        }),
      )
      return
    }
    const view = dayView(snapshot, date)
    if (command === 'due') {
      console.log(
        JSON.stringify({
          date,
          ...view,
          pending: state.pending.length,
          lastSync: state.lastSync,
          unreadable: projection.unreadable,
        }),
      )
      return
    }
    if (command === 'log') {
      if (!values.item || !values.key) throw new Error('Supply both --key and --item.')
      const id = state.profile.deviceId + '/' + values.key
      const existing = projection.operations.find((o) => o.id === id)
      if (existing) {
        if (
          existing.change.kind !== 'log' ||
          existing.change.entry.itemId !== values.item ||
          (values.date && existing.change.entry.activityDate !== date)
        )
          throw new Error('Key already used with different input.')
        console.log(
          JSON.stringify({ id, entryId: existing.change.entry.entryId, pending: state.pending.includes(id) }),
        )
        return
      }
      const task = [...view.daily, ...view.weekly].find((task) => task.itemId === values.item)
      if (!task) throw new Error('Unknown or unscheduled item.')
      const next = logCheck(snapshot, task, date)
      const operation = { ...next.lastOperation!, id }
      const peer = await addLocal(state.peer, state.profile, operation)
      await persist({ ...state, peer, pending: [...state.pending, id] })
      console.log(JSON.stringify({ id, entryId: next.entries.at(-1)!.entryId, pending: true }))
      return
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

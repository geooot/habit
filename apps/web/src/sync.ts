import { snapshotActions } from '@habit/client/actions'
import { agentSession, executeTool } from './agent'
import { createSignal } from 'solid-js'
import {
  enableRecovery,
  exportBackup,
  verifiedArchive,
  recoveryRoom,
  recoverBackup,
  type Restore,
  connect,
  enroll,
  enrollment,
  pairingCode,
  pairingRoom,
  removeDevice,
  sponsor,
  synchronize,
  type Member,
  type Installation,
  type Review,
  type Snapshot,
  type Entry,
  type Channel,
} from '@habit/client'
import type { openPreview } from './storage'
import { livePeers } from './live'

export async function createController(store: Awaited<ReturnType<typeof openPreview>>) {
  const [current, setCurrent] = createSignal(store.state)
  const [busy, setBusy] = createSignal('')
  const [syncing, setSyncing] = createSignal<string>()
  const [message, setMessage] = createSignal('')
  const [code, setCode] = createSignal('')
  const [approval, setApproval] = createSignal<Parameters<Review>[0] & { approved?: boolean }>()
  const [unmatched, setUnmatched] = createSignal<Entry[]>([])
  const [unreadable, setUnreadable] = createSignal(0)
  let decision: ((choice: boolean) => void) | undefined
  let controller: AbortController | undefined
  const { journal } = store
  let state = store.state
  let snapshot!: Snapshot
  let callback: ((next: Snapshot) => void) | undefined
  const [connected, setConnected] = createSignal<string[]>([])
  const live = livePeers({
    journal,
    state: () => state,
    writer,
    changed(id, online) {
      setConnected((ids) =>
        online ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((key) => key !== id),
      )
    },
  })
  // Serialize durable commits only. No network operation can block a local edit.
  let writes = Promise.resolve()
  function enqueue<T>(task: () => Promise<T>) {
    const result = writes.then(task)
    writes = result.then(
      () => {},
      () => {},
    )
    return result
  }
  const [localCount, setLocalCount] = createSignal(0)
  const paired = () => current().profile.members.length > 1
  const canJoin = () => !paired() && !current().peer.accountId
  let timer: number | undefined
  async function show(next: Installation) {
    const view = await journal.project(next.peer, next.profile)
    store.scheduleCheckpoint()
    snapshot = view.snapshot
    setLocalCount(view.operations.length)
    setUnreadable(view.unreadable)
    setUnmatched(view.unmatched)
    setCurrent(next)
    callback?.(snapshot)
  }
  await show(state)
  async function commit(next: Installation, base: Installation, source?: string) {
    if (state !== base) throw new Error('Data changed while syncing. Please retry.')
    await store.write(next)
    state = next
    const membership = next.profile.directory !== base.profile.directory
    if (membership || next.peer !== base.peer) {
      await show(next)
      if (membership && !controller) live.update(next)
      live.notify(source)
    } else setCurrent(next)
  }
  function persist(next: Installation, base: Installation, source?: string) {
    return enqueue(() => commit(next, base, source))
  }
  function status() {
    const active = current()
    if (unmatched().length) return 'Offline check-ins need attention in Settings'
    if (unreadable()) return 'Some updates could not be verified'
    if (!paired())
      return 'This device only · ' + localCount() + ' local ' + (localCount() === 1 ? 'change' : 'changes')
    if (active.pending.length) return active.pending.length + ' pending · Saved on this device'
    if (!active.lastSync) return 'Saved on this device'
    return (
      'Last synced ' +
      new Date(active.lastSync).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    )
  }
  function save(next: Snapshot) {
    return enqueue(() => saveLocal(next))
  }
  async function saveLocal(next: Snapshot) {
    if (next === snapshot) return snapshot
    if (
      next.accountId !== snapshot.accountId ||
      !next.lastOperation ||
      next.pendingCount !== snapshot.pendingCount + 1
    )
      throw new Error('Data changed. Reopen this item and try again.')
    const original = state
    const op = next.lastOperation
    const peer = await journal.add(original.peer, original.profile, [op])
    await commit({ ...original, peer, pending: [...original.pending, op.id] }, original)
    schedule()
    return snapshot
  }
  const agent = agentSession(store, (name, args, active) =>
    enqueue(async () => {
      // Recheck inside the same queue as user edits and peer commits.
      if (!active() || state.profile.deviceId !== state.profile.ownerId) throw new Error('Session ended')
      const { operations } = await journal.project(state.peer, state.profile)
      if (!active()) throw new Error('Session ended')
      return executeTool(name, args, (date) =>
        snapshotActions(
          {
            snapshot,
            operations,
            pending: state.pending,
            lastSync: state.lastSync,
            unreadable: unreadable(),
            async save(next, id) {
              if (!active()) throw new Error('Session ended')
              await saveLocal({ ...next, lastOperation: { ...next.lastOperation!, id } })
            },
          },
          date,
        ),
      )
    }),
  )
  const confirm: Review = (details) =>
    new Promise((resolve) => {
      setApproval(details)
      const expire = setTimeout(() => decision?.(false), 100000)
      decision = (value) => {
        clearTimeout(expire)
        decision = undefined
        if (value) setApproval({ ...details, approved: true })
        resolve(value)
      }
    })
  async function run(action: string, task: (signal: AbortSignal) => Promise<string>) {
    if (controller) return
    controller = new AbortController()
    setBusy(action)
    setMessage('')
    try {
      setMessage(await task(controller.signal))
      return true
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Connection failed. Try again.')
      return false
    } finally {
      decision?.(false)
      setApproval(undefined)
      setCode('')
      setBusy('')
      setSyncing(undefined)
      controller = undefined
      live.update(state)
    }
  }
  const server = location.origin
  async function withChannel(
    room: string,
    init: boolean,
    signal: AbortSignal,
    task: (link: Channel) => Promise<unknown>,
    timeout?: number,
  ) {
    const link = await connect(server, room, init, signal, timeout)
    try {
      await task(link)
    } finally {
      link.close()
    }
  }
  function writer(source?: string) {
    let base = state
    return async (next: Installation) => {
      await enqueue(async () => {
        // An acknowledgement can arrive after another local edit. Only
        // clear the operations included in the acknowledged exchange.
        if (
          state !== base &&
          next.lastSync &&
          !next.pending.length &&
          base.profile === next.profile &&
          base.peer.update === next.peer.update &&
          state.profile === base.profile
        ) {
          const delivered = new Set(base.pending)
          next = {
            ...state,
            pending: state.pending.filter((id) => !delivered.has(id)),
            lastSync: next.lastSync,
            peerSync: next.peerSync,
          }
          base = state
        }
        await commit(next, base, source)
      })
      base = next
    }
  }
  async function pair(input: string, storageOnly = false) {
    let paired: Member | undefined
    const success = await run('Pairing', async (signal) => {
      const room = await pairingRoom(input.trim())
      const commit = writer()
      const owner = state
      const review: Review = (details) => {
        if (storageOnly && details.access !== 'sync')
          throw new Error('This code requests access to your habits. Use a sync-only storage code.')
        return confirm(details)
      }
      // Owners created before recovery support need a signed recovery package
      // in the directory the peer receives during the initial exchange.
      const prepared =
        storageOnly && !owner.profile.recoveryKey
          ? { ...owner, profile: await enableRecovery(owner.profile, store.recoveryKey) }
          : owner

      await withChannel(room, true, signal, async (link) => {
        const joined = await sponsor(prepared, link, review, commit)
        paired = joined.profile.members.at(-1)
      })
      return 'Device paired and synced'
    })
    return success ? paired : undefined
  }
  function request() {
    return run('Waiting for owner', async (signal) => {
      if (!canJoin()) throw new Error('Use a fresh browser profile to preserve local work.')
      const keys = await enrollment('Web device', 'edit')
      const value = pairingCode()
      setCode(value)
      await withChannel(
        await pairingRoom(value),
        false,
        signal,
        (link) => {
          if (!canJoin()) throw new Error('This profile already has local work.')
          return enroll(keys, link, confirm, writer())
        },
        120000,
      )
      return 'Joined and synced'
    })
  }
  function listen() {
    return run('Listening', async (signal) => {
      await withChannel(
        state.profile.deviceId,
        false,
        signal,
        (link) => synchronize(state, link, writer(), undefined, undefined, journal),
        120000,
      )
      return 'Synced with device'
    })
  }
  function sync(id: string, automatic = false) {
    return run('Syncing', async (signal) => {
      setSyncing(id)
      const peer = state.profile.members.find((m) => m.device.deviceId === id)
      if (!peer || peer.device.revokedAt) throw new Error('Device is no longer paired.')
      if (connected().includes(id)) {
        await live.request(id, signal)
      } else {
        const attempt = new AbortController()
        const abort = AbortSignal.any([signal, attempt.signal])
        try {
          // Also support one-shot listeners, including the CLI. A pending
          // browser connection can become ready while we wait for one.
          const direct = withChannel(
            id,
            true,
            abort,
            (link) => synchronize(state, link, writer(id), id, undefined, journal),
            automatic ? 7000 : 18000,
          )
          if (peer.device.capabilities.includes('decrypt'))
            await Promise.race([live.request(id, abort), direct])
          else await direct
        } finally {
          attempt.abort()
        }
      }
      return 'Synced with device'
    })
  }
  function schedule() {
    clearTimeout(timer)
    timer = window.setTimeout(async () => {
      if (!state.automatic || !navigator.onLine || document.hidden || controller) return
      for (const peer of state.profile.members) {
        if (
          !peer.device.revokedAt &&
          peer.device.deviceId !== state.profile.deviceId &&
          !peer.device.capabilities.includes('decrypt')
        )
          await sync(peer.device.deviceId, true)
      }
    }, 750)
  }
  function resume() {
    live.update(state)
    schedule()
  }
  window.addEventListener('online', resume)
  window.addEventListener('offline', () => live.update(undefined))
  window.addEventListener('pagehide', () => live.update(undefined))
  window.addEventListener('pageshow', resume)
  document.addEventListener('visibilitychange', resume)
  resume()
  async function recoveryKey() {
    return enqueue(async () => {
      if (state.profile.ownerId === state.profile.deviceId && !state.profile.recoveryKey) {
        const base = state
        const profile = await enableRecovery(base.profile, store.recoveryKey)
        await commit({ ...base, profile }, base)
        schedule()
      }
      return store.recoveryKey
    })
  }
  async function download() {
    return enqueue(async () => {
      const savedAt = new Date().toISOString()
      return exportBackup(await verifiedArchive(state, savedAt))
    })
  }
  async function retrieve(id: string, key: string, signal: AbortSignal) {
    const link = await connect(server, recoveryRoom(id), true, signal, 20000)
    try {
      return await recoverBackup(id, key, link)
    } finally {
      link.close()
    }
  }
  async function replace(restore?: Restore) {
    if (controller) throw new Error('Wait for sync to finish or cancel it first.')
    agent.stop()
    clearTimeout(timer)
    live.update(undefined)
    try {
      await enqueue(() => store.replace(restore?.state))
    } catch (error) {
      resume()
      throw error
    }
  }
  return {
    recoveryKey,
    download,
    retrieve,
    replace,
    initial: snapshot,
    agent,
    introduction: store.introduction,
    remember: store.remember,
    save,
    status,
    current,
    connected,
    busy,
    syncing,
    message,
    approval,
    code,
    unreadable,
    unmatched,
    localCount,
    paired,
    canJoin,
    subscribe(fn: (value: Snapshot) => void) {
      callback = fn
      return () => {
        callback = undefined
      }
    },
    pair,
    request,
    sync,
    listen,
    decide(yes: boolean) {
      decision?.(yes)
    },
    cancel() {
      controller?.abort()
      decision?.(false)
    },
    revoke(id: string) {
      return run('Revoking', async () => {
        const base = state
        await persist(await removeDevice(base, id), base)
        schedule()
        return 'Device revoked here. Sync remaining devices to distribute the change.'
      })
    },
    automatic(value: boolean) {
      return run('Saving', async () => {
        await persist({ ...state, automatic: value }, state)
        if (value) schedule()
        return ''
      })
    },
  }
}
export type SyncController = Awaited<ReturnType<typeof createController>>

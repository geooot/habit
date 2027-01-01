import { createSignal } from 'solid-js'
import {
  enableRecovery,
  exportBackup,
  verifiedArchive,
  recoveryChannel,
  recoverBackup,
  type Restore,
  connect,
  enroll,
  enrollment,
  pairingCode,
  removeDevice,
  sponsor,
  syncMailbox,
  syncFailure,
  requireCapability,
  member,
  type Member,
  type Installation,
  type Review,
  type Snapshot,
  type Entry,
  type Channel,
} from '@habit/client'
import type { openPreview } from './storage'

export async function createController(store: Awaited<ReturnType<typeof openPreview>>) {
  const [current, setCurrent] = createSignal(store.state)
  const [busy, setBusy] = createSignal('')
  const [syncing, setSyncing] = createSignal<string>()
  const [message, setMessage] = createSignal('')
  const [code, setCode] = createSignal('')
  const [approval, setApproval] = createSignal<Parameters<Review>[0] & { approved?: boolean }>()
  const [unmatched, setUnmatched] = createSignal<Entry[]>([])
  const [unreadable, setUnreadable] = createSignal(0)
  let decision: ((choice: boolean | { durationMinutes: number }) => void) | undefined
  let controller: AbortController | undefined
  const { journal } = store
  let state = store.state
  let snapshot!: Snapshot
  let callback: ((next: Snapshot) => void) | undefined
  let background: AbortController | undefined
  const [failure, setFailure] = createSignal('')
  let retry = 0
  function synced() {
    retry = 0
    setFailure('')
  }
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
  // Membership checks enforce the deadline even while the owner is asleep.
  // On return the owner publishes revocations and rotates the content key.
  let expiryTimer: number | undefined
  function scheduleExpiry() {
    clearTimeout(expiryTimer)
    if (state.profile.deviceId !== state.profile.ownerId) return
    const deadlines = state.profile.members.flatMap(({ device }) =>
      !device.revokedAt && device.expiresAt ? [Date.parse(device.expiresAt)] : [],
    )
    if (deadlines.length)
      expiryTimer = window.setTimeout(expire, Math.max(0, Math.min(...deadlines) - Date.now()))
  }
  async function expire() {
    try {
      await enqueue(async () => {
        if (state.profile.deviceId !== state.profile.ownerId) return
        for (const { device } of state.profile.members) {
          if (!device.revokedAt && device.expiresAt && Date.parse(device.expiresAt) <= Date.now()) {
            await commit(await removeDevice(state, device.deviceId), state)
            schedule()
          }
        }
      })
      scheduleExpiry()
    } catch {
      setMessage('Could not revoke expired access. Reopen Habit to retry.')
      clearTimeout(expiryTimer)
      expiryTimer = window.setTimeout(expire, 30000)
    }
  }
  await show(state)
  await expire()
  class ConcurrentEdit extends Error {}
  async function commit(next: Installation, base: Installation) {
    if (state !== base) throw new ConcurrentEdit('Data changed while syncing. Please retry.')
    await store.write(next)
    state = next
    const membership = next.profile.directory !== base.profile.directory
    if (membership || next.peer !== base.peer) {
      await show(next)
      if (membership) scheduleExpiry()
    } else setCurrent(next)
  }
  function persist(next: Installation, base: Installation) {
    return enqueue(() => commit(next, base))
  }
  function status() {
    const active = current()
    if (unmatched().length) return 'Offline check-ins need attention in Settings'
    if (unreadable()) return 'Some updates could not be verified'
    if (!paired())
      return 'This device only · ' + localCount() + ' local ' + (localCount() === 1 ? 'change' : 'changes')
    if (failure())
      return failure() + (active.pending.length ? ' · ' + active.pending.length + ' pending' : '')
    if (active.pending.length) return active.pending.length + ' pending · Saved on this device'
    if (active.mailbox?.waiting.length) return 'Encrypted changes queued for delivery'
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
  function agents() {
    const profile = current().profile
    if (profile.ownerId !== profile.deviceId) return []
    return profile.members.filter(
      (m) => m.device.kind === 'agent' && !m.device.revokedAt && Date.parse(m.device.expiresAt!) > Date.now(),
    )
  }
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
    background?.abort()
    controller = new AbortController()
    setBusy(action)
    setMessage('')
    try {
      await writes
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
      schedule()
    }
  }
  const server = location.origin
  async function withChannel(
    pairingCode: string,
    init: boolean,
    signal: AbortSignal,
    task: (link: Channel) => Promise<unknown>,
    timeout?: number,
  ) {
    const link = await connect(server, pairingCode, init, signal, timeout)
    try {
      await task(link)
    } finally {
      link.close()
    }
  }
  function writer() {
    let base = state
    return async (next: Installation) => {
      await persist(next, base)
      base = next
    }
  }
  async function pair(input: string, storageOnly = false, agentOnly = false) {
    let paired: Member | undefined
    const success = await run('Pairing', async (signal) => {
      const commit = writer()
      const owner = state
      const review: Review = (details) => {
        if (agentOnly && (details.kind !== 'agent' || details.access === 'sync'))
          throw new Error('Use a temporary agent pairing code.')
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

      await withChannel(input.trim(), true, signal, async (link) => {
        const joined = await sponsor(
          prepared,
          link,
          review,
          async (next) => {
            await commit(next)
            await syncMailbox(server, next, commit, signal, next.profile.members.at(-1)!.device.deviceId)
          },
          input.trim(),
        )
        paired = joined.profile.members.at(-1)
      })
      synced()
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
        value,
        false,
        signal,
        (link) => {
          if (!canJoin()) throw new Error('This profile already has local work.')
          return enroll(keys, link, confirm, writer())
        },
        120000,
      )
      await syncMailbox(server, state, writer(), signal)
      return 'Joined and synced'
    })
  }
  function sync(id: string) {
    return run('Syncing', async (signal) => {
      if (!paired()) throw new Error('Pair a device first.')
      setSyncing(id)
      const profile = state.profile
      const peer = member(profile, id).device
      requireCapability(peer, profile.accountId, 'sync')
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(20000)])
      let next = await syncMailbox(server, state, writer(), timeout, peer.deviceId)
      synced()
      // Back up now and Check connection must wait for the storage device
      // itself to commit. Queue acceptance alone cannot promise a backup.
      if (!peer.capabilities.includes('decrypt')) {
        while (next.mailbox?.waiting.includes(peer.deviceId)) {
          if (timeout.aborted) throw new Error('Backup queued. The storage peer has not confirmed receipt.')
          await new Promise((resolve) => setTimeout(resolve, 400))
          next = await syncMailbox(server, state, writer(), timeout)
        }
        return 'Synced with device'
      }
      return next.mailbox?.waiting.length ? 'Queued for delivery' : 'Up to date'
    })
  }
  function schedule(ms = 75) {
    clearTimeout(timer)
    if (!paired() || !state.automatic || !navigator.onLine || document.hidden || controller) return
    if (
      state.mailbox?.revision === state.profile.revision &&
      !state.profile.members.some(
        ({ device }) => device.deviceId !== state.profile.deviceId && !device.revokedAt,
      )
    )
      return
    timer = window.setTimeout(checkInbox, ms)
  }
  async function checkInbox() {
    if (!paired() || !state.automatic || !navigator.onLine || document.hidden || controller || background)
      return
    const task = new AbortController()
    background = task
    const before = state
    try {
      await syncMailbox(server, before, writer(), AbortSignal.any([task.signal, AbortSignal.timeout(25000)]))
      synced()
    } catch (error) {
      if (!task.signal.aborted && !(error instanceof ConcurrentEdit)) {
        // A failed post also persists its nonce. State changes do not imply success.
        retry = Math.min(60000, retry ? 2 * retry : 5000)
        setFailure(syncFailure(error))
      }
    } finally {
      if (background === task) {
        background = undefined
        schedule(retry || (state.pending.length && state !== before ? 50 : 1500))
      }
    }
  }
  function pause() {
    clearTimeout(timer)
    background?.abort()
    background = undefined
  }
  function resume() {
    if (document.hidden) return pause()
    scheduleExpiry()
    schedule()
  }
  window.addEventListener('online', resume)
  window.addEventListener('offline', pause)
  window.addEventListener('pagehide', pause)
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
    const link = await recoveryChannel(server, id, true, signal)
    try {
      return await recoverBackup(id, key, link)
    } finally {
      link.close()
    }
  }
  async function replace(restore?: Restore) {
    if (controller) throw new Error('Wait for sync to finish or cancel it first.')
    clearTimeout(expiryTimer)
    clearTimeout(timer)
    pause()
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
    agents,
    introduction: store.introduction,
    remember: store.remember,
    save,
    status,
    current,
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
    decide(yes: boolean, minutes?: number) {
      decision?.(yes && minutes !== undefined ? { durationMinutes: minutes } : yes)
    },
    cancel() {
      controller?.abort()
      decision?.(false)
    },
    revoke(id: string) {
      return run('Revoking', async (signal) => {
        const base = state
        await persist(await removeDevice(base, id), base)
        try {
          await syncMailbox(server, state, writer(), AbortSignal.any([signal, AbortSignal.timeout(10000)]))
          synced()
          return 'Device revoked'
        } catch {
          return 'Device revoked here. Sync to distribute the change.'
        }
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

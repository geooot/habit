import { createSignal } from 'solid-js'
import {
  addLocal,
  connect,
  enroll,
  enrollment,
  initialize,
  pairingCode,
  pairingRoom,
  projectPeer,
  removeDevice,
  sponsor,
  synchronize,
  type Installation,
  type Review,
  type Snapshot,
  type Channel,
  resolveReview,
  type ReviewItem,
} from '@habit/client'
import type { openPreview } from './storage'

export async function createController(store: Awaited<ReturnType<typeof openPreview>>) {
  const [current, setCurrent] = createSignal(store.state)
  const [busy, setBusy] = createSignal('')
  const [message, setMessage] = createSignal('')
  const [code, setCode] = createSignal('')
  const [approval, setApproval] = createSignal<Parameters<Review>[0]>()
  const [review, setReview] = createSignal<ReviewItem[]>([])
  const [unreadable, setUnreadable] = createSignal(0)
  let decision: ((choice: boolean) => void) | undefined
  let controller: AbortController | undefined
  let state = store.state
  let snapshot = store.initial
  let callback: ((next: Snapshot) => void) | undefined
  let writing = false
  const [localCount, setLocalCount] = createSignal(snapshot.pendingCount)
  let timer: number | undefined
  async function show(next: Installation) {
    const view = await projectPeer(next.peer, next.profile)
    snapshot = view.snapshot
    setReview(view.reviews)
    setUnreadable(view.unreadable)
    setCurrent(next)
    callback?.(snapshot)
  }
  if (state) await show(state)
  async function persist(next: Installation, base: Installation | undefined) {
    if (writing || state !== base) throw new Error('Data changed while syncing. Please retry.')
    writing = true
    try {
      await store.write(undefined, next)
      state = next
      await show(next)
    } finally {
      writing = false
    }
  }
  function status() {
    const active = current()
    if (!active)
      return 'This device only · ' + localCount() + ' local ' + (localCount() === 1 ? 'change' : 'changes')
    if (review().length || unreadable()) return 'Changes need review in Settings'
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
  async function save(next: Snapshot) {
    if (next === snapshot) return snapshot
    if (
      writing ||
      next.accountId !== snapshot.accountId ||
      !next.lastOperation ||
      next.pendingCount !== snapshot.pendingCount + 1
    )
      throw new Error('Data changed. Reopen this item and try again.')
    const original = state
    const op = next.lastOperation
    if (!original) {
      writing = true
      try {
        await store.write(op)
        snapshot = next
        setLocalCount(next.pendingCount)
      } finally {
        writing = false
      }
    } else {
      const peer = await addLocal(original.peer, original.profile, op)
      await persist({ ...original, peer, pending: [...original.pending, op.id] }, original)
      schedule()
    }
    return snapshot
  }
  const confirm: Review = (details) =>
    new Promise((resolve) => {
      setApproval(details)
      const expire = setTimeout(() => decision?.(false), 100000)
      decision = (value) => {
        clearTimeout(expire)
        decision = undefined
        setApproval(undefined)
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
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Connection failed. Try again.')
    } finally {
      decision?.(false)
      setCode('')
      setBusy('')
      controller = undefined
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
  function writer() {
    let base = state
    return async (next: Installation) => {
      await persist(next, base)
      base = next
    }
  }
  function pair(input: string) {
    return run('Pairing', async (signal) => {
      const room = await pairingRoom(input.trim())
      await withChannel(room, true, signal, async (link) => {
        const count = store.operations.length
        const commit = writer()
        const owner =
          state ??
          (await initialize(snapshot.accountId, snapshot.timeZone, store.operations.slice(), 'This device'))
        await sponsor(owner, link, confirm, async (next) => {
          if (count !== store.operations.length) throw new Error('Local data changed. Pair again.')
          await commit(next)
        })
      })
      return 'Device paired and synced'
    })
  }
  function request() {
    return run('Waiting for owner', async (signal) => {
      if (state || store.operations.length)
        throw new Error('Use a fresh browser profile to preserve local work.')
      const keys = await enrollment('Web device', 'edit')
      const value = pairingCode()
      setCode(value)
      await withChannel(
        await pairingRoom(value),
        false,
        signal,
        (link) => {
          if (state || store.operations.length) throw new Error('This profile already has local work.')
          const commit = writer()
          return enroll(keys, link, confirm, async (next) => {
            if (store.operations.length) throw new Error('This profile already has local work.')
            await commit(next)
          })
        },
        120000,
      )
      return 'Joined and synced'
    })
  }
  function listen() {
    return run('Listening', async (signal) => {
      await withChannel(
        state!.profile.deviceId,
        false,
        signal,
        (link) => synchronize(state!, link, writer()),
        120000,
      )
      return 'Synced with device'
    })
  }
  function sync(id: string, automatic = false) {
    return run('Syncing', async (signal) => {
      await withChannel(
        id,
        true,
        signal,
        (link) => synchronize(state!, link, writer(), id),
        automatic ? 7000 : 18000,
      )
      return 'Synced with device'
    })
  }
  function schedule() {
    clearTimeout(timer)
    timer = window.setTimeout(async () => {
      if (!state?.automatic || !navigator.onLine || document.hidden || controller) return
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
  window.addEventListener('online', schedule)
  document.addEventListener('visibilitychange', schedule)
  schedule()
  return {
    initial: snapshot,
    introduction: store.introduction,
    remember: store.remember,
    save,
    status,
    current,
    busy,
    message,
    approval,
    code,
    review,
    unreadable,
    localCount,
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
    resolve(item: ReviewItem, action: 'keep' | 'retry') {
      return run('Resolving change', async () => {
        const base = state!
        const id = crypto.randomUUID()
        const peer = await resolveReview(base.peer, base.profile, item, action, id)
        await persist({ ...base, peer, pending: [...base.pending, id] }, base)
        schedule()
        return action === 'keep' ? 'Kept the current version' : 'Applied the proposed change'
      })
    },
    revoke(id: string) {
      return run('Revoking', async () => {
        const base = state!
        await persist(await removeDevice(base, id), base)
        schedule()
        return 'Device revoked here. Sync remaining devices to distribute the change.'
      })
    },
    automatic(value: boolean) {
      return run('Saving', async () => {
        await persist({ ...state!, automatic: value }, state)
        if (value) schedule()
        return ''
      })
    },
  }
}
export type SyncController = Awaited<ReturnType<typeof createController>>

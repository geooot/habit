import { connect, type Channel, type Installation, type Persist, synchronize } from '@habit/client'

type LiveOptions = {
  state: () => Installation
  writer: (source: string) => Persist
  changed: (id: string, connected: boolean) => void
}

// Two browsers independently choose opposite WebRTC roles in a room unique
// to this pair. A waiting browser never takes the CLI's one-shot listen slot.
async function roomFor(account: string, local: string, remote: string) {
  const key = JSON.stringify(['habit-live-v1', account, ...[local, remote].sort()])
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

type Ticket = ReturnType<typeof Promise.withResolvers<void>>

function follow(id: string, options: LiveOptions) {
  const controller = new AbortController()
  const { signal } = controller
  let wake: (() => void) | undefined
  let queued: Ticket[] = []
  let active: Ticket[] = []
  let retry: number | undefined
  let failures = 0
  const profile = options.state().profile
  const offer = profile.deviceId < id
  const room = roomFor(profile.accountId, profile.deviceId, id)

  function reject(error: unknown) {
    for (const ticket of [...queued, ...active]) ticket.reject(error)
    queued = []
    active = []
  }
  async function session(link: Channel) {
    // Each round starts with one marker from each side. Simultaneous edits
    // share a round. An edit during the exchange queues the following round.
    let sent = false
    let busy = false
    let dirty = false
    const start = () => {
      if (sent || busy || signal.aborted) return
      sent = true
      try {
        link.send('!sync')
      } catch {
        link.close()
      }
    }
    wake = () => {
      dirty = true
      start()
    }
    const ping = window.setInterval(() => {
      try {
        link.send('!ping')
      } catch {
        link.close()
      }
    }, 30000)
    const channel: Channel = {
      ...link,
      async receive() {
        for (;;) {
          const frame = await link.receive()
          if (frame !== '!ping') return frame
        }
      },
    }
    try {
      start()
      for (;;) {
        if ((await channel.receive()) !== '!sync') throw new Error('Unexpected live sync frame')
        signal.throwIfAborted()
        start()
        sent = false
        dirty = false
        busy = true
        active = queued
        queued = []
        await synchronize(options.state(), channel, options.writer(id), offer ? id : undefined, id)
        signal.throwIfAborted()
        failures = 0
        options.changed(id, true)
        for (const ticket of active) ticket.resolve()
        active = []
        busy = false
        if (dirty) start()
      }
    } finally {
      wake = undefined
      clearInterval(ping)
      link.close()
    }
  }

  async function open() {
    try {
      const link = await connect(location.origin, await room, offer, signal, 105000)
      await session(link)
    } catch (error) {
      if (signal.aborted) return
      options.changed(id, false)
      reject(error)
      // The server expires unattended rooms. Rejoin after disconnects
      // without turning an offline device into a stream of error banners.
      retry = window.setTimeout(open, Math.min(15000, 500 * 2 ** failures++) + Math.random() * 300)
    }
  }
  void open()
  return {
    notify() {
      wake?.()
    },
    sync(signal: AbortSignal) {
      const ticket = Promise.withResolvers<void>()
      const cancel = () => ticket.reject(new Error('Sync cancelled'))
      signal.addEventListener('abort', cancel, { once: true })
      queued.push(ticket)
      wake?.()
      return ticket.promise.finally(() => signal.removeEventListener('abort', cancel))
    },
    stop() {
      controller.abort()
      clearTimeout(retry)
      reject(new Error('Live connection closed'))
      options.changed(id, false)
    },
  }
}

export function livePeers(options: LiveOptions) {
  const peers = new Map<string, ReturnType<typeof follow>>()
  function update(state: Installation | undefined) {
    const ids = new Set<string>()
    if (state?.automatic && navigator.onLine && !document.hidden) {
      const { profile } = state
      for (const { device } of profile.members) {
        if (
          !device.revokedAt &&
          device.deviceId !== profile.deviceId &&
          device.capabilities.includes('decrypt')
        ) {
          ids.add(device.deviceId)
        }
      }
    }
    for (const [id, peer] of peers) {
      if (!ids.has(id)) {
        peers.delete(id)
        peer.stop()
      }
    }
    for (const id of ids) if (!peers.has(id)) peers.set(id, follow(id, options))
  }
  return {
    update,
    async request(id: string, signal: AbortSignal) {
      const active = peers.get(id)
      if (active) return active.sync(signal)
      // With automatic sync disabled, two explicit requests can still meet.
      // Only keep this channel for the requested exchange.
      const once = follow(id, options)
      try {
        await once.sync(signal)
      } finally {
        once.stop()
      }
    },
    notify(except?: string) {
      for (const [id, peer] of peers) if (id !== except) peer.notify()
    },
  }
}

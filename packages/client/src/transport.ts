import type { Link } from './protocol.ts'

export type Channel = Link & { binding: string; close(): void }
export function serverOrigin(server: string) {
  const url = new URL(server)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error('Use a signaling origin without credentials or a path.')
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('Use HTTPS or loopback HTTP for signaling.')
  return url
}

export function endpoint(server: string, room: string) {
  const url = serverOrigin(server)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(room)) throw new Error('Invalid rendezvous')
  url.pathname = '/signal/' + room
  return url.href
}

function fingerprint(description: RTCSessionDescription | null) {
  const value = description?.sdp.match(/^a=fingerprint:sha-256 ([0-9a-f:]+)\r?$/im)?.[1]
  if (!value || !/^([0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(value))
    throw new Error('Missing secure WebRTC fingerprint')
  return value.toLowerCase()
}

// Both installations must agree on the rendezvous and the actual WebRTC
// channel. Each validates its own signaling URL, which can differ across
// a reverse proxy. The offerer's DTLS fingerprint always comes first.
export async function connect(
  server: string,
  room: string,
  initiator: boolean,
  signal?: AbortSignal,
  timeout = 20000,
  onListening?: () => void,
): Promise<Channel> {
  signal?.throwIfAborted()
  const url = endpoint(server, room)
  const socket = new WebSocket(url)
  if (onListening) socket.addEventListener('open', onListening, { once: true })
  const pc = new RTCPeerConnection({ iceServers: [] })
  const pending = Promise.withResolvers<Channel>()
  let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
  const inbox: string[] = []
  let disconnected: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let channel: RTCDataChannel | undefined
  const abort = () => stop(new Error('Connection cancelled'))
  const timer = setTimeout(
    () => stop(new Error('No peer available. Check the code, connection and server.')),
    timeout,
  )
  function stop(error = new Error('Peer disconnected')) {
    if (closed) return
    closed = true
    clearTimeout(disconnected)
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    pending.reject(error)
    waiting?.reject(error)
    socket.close()
    pc.close()
  }
  signal?.addEventListener('abort', abort, { once: true })
  function attach(dc: RTCDataChannel) {
    if (channel || dc.label !== 'habit-v1') return stop()
    channel = dc
    dc.onmessage = (event) => {
      if (typeof event.data !== 'string' || event.data.length > 16384 || inbox.length >= 256) return stop()
      if (waiting) {
        waiting.resolve(event.data)
        waiting = undefined
      } else inbox.push(event.data)
    }
    dc.onerror = () => stop()
    dc.onclose = () => stop()
    dc.onopen = () => {
      try {
        const local = fingerprint(pc.localDescription),
          remote = fingerprint(pc.remoteDescription)
        if (local === remote) throw new Error('Invalid WebRTC peer')
        const binding = JSON.stringify([
          'habit-channel-v2',
          room,
          initiator ? local : remote,
          initiator ? remote : local,
        ])
        socket.close()
        clearTimeout(timer)
        pending.resolve({
          binding,
          close: () => stop(),
          send(data) {
            if (closed) throw new Error('Peer disconnected')
            if (data.length > 16384) throw new Error('Frame too large')
            dc.send(data)
          },
          async receive() {
            if (inbox.length) return inbox.shift()!
            if (closed || waiting) throw new Error('Channel unavailable')
            const request = Promise.withResolvers<string>()
            waiting = request
            const limit = setTimeout(() => stop(new Error('Peer response timed out')), 120000)
            try {
              return await request.promise
            } finally {
              clearTimeout(limit)
            }
          },
        })
      } catch {
        stop(new Error('WebRTC authentication unavailable'))
      }
    }
  }
  pc.ondatachannel = (e) => attach(e.channel)
  pc.onconnectionstatechange = () => {
    clearTimeout(disconnected)
    if (closed) return
    if (pc.connectionState === 'failed') stop(new Error('WebRTC connection failed'))
    // A network transition can briefly interrupt ICE without closing the data channel.
    if (pc.connectionState === 'disconnected') disconnected = setTimeout(() => stop(), 10000)
  }
  socket.onerror = () => stop(new Error('Could not reach signaling server.'))
  async function publish() {
    if (pc.iceGatheringState !== 'complete')
      await new Promise<void>((resolve) => {
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete' || closed) resolve()
        }
      })
    const { type, sdp } = pc.localDescription!
    socket.send(JSON.stringify({ type, sdp }))
  }
  let ready = false,
    negotiated = false
  socket.onclose = () => {
    if (!negotiated) stop(new Error('Signaling connection closed. Try again.'))
  }
  async function signalMessage(data: string) {
    if (data === 'ready' && !ready) {
      ready = true
      if (initiator) {
        attach(pc.createDataChannel('habit-v1'))
        await pc.setLocalDescription(await pc.createOffer())
        await publish()
      }
      return
    }
    const remote = JSON.parse(data)
    if (!ready || negotiated || remote.type !== (initiator ? 'answer' : 'offer'))
      throw new Error('Unexpected signal')
    negotiated = true
    await pc.setRemoteDescription(remote)
    if (!initiator) {
      await pc.setLocalDescription(await pc.createAnswer())
      await publish()
    }
  }
  socket.onmessage = (e) =>
    void signalMessage(e.data).catch(() => stop(new Error('Could not establish WebRTC connection.')))
  return pending.promise
}

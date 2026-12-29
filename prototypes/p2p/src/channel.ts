import type { Link } from './sync.ts'

// Bounded, one-shot fixture protocol. Signaling closes before data exchange.
export async function connect(pc: RTCPeerConnection, url: string, initiator: boolean): Promise<Link> {
  const socket = new WebSocket(url)
  const pending = Promise.withResolvers<Link>()
  const timeout = setTimeout(() => pending.reject(new Error('Connection timed out')), 15000)
  function attach(channel: RTCDataChannel) {
    const inbox: string[] = []
    let waiting: ReturnType<typeof Promise.withResolvers<string>> | undefined
    channel.onmessage = (event) => {
      if (waiting) {
        waiting.resolve(event.data)
        waiting = undefined
      } else inbox.push(event.data)
    }
    channel.onclose = () => waiting?.reject(new Error('Peer disconnected'))
    channel.onopen = () =>
      pending.resolve({
        send(data) {
          if (data.length > 16000) throw new Error('Spike frame limit exceeded')
          channel.send(data)
        },
        receive() {
          if (inbox.length) return Promise.resolve(inbox.shift()!)
          if (channel.readyState !== 'open') throw new Error('Channel closed')
          waiting = Promise.withResolvers<string>()
          return waiting.promise
        },
      })
  }
  pc.ondatachannel = (e) => attach(e.channel)
  socket.onerror = () => pending.reject(new Error('Signaling failed'))
  async function publish() {
    if (pc.iceGatheringState !== 'complete')
      await new Promise<void>((resolve) => {
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') resolve()
        }
      })
    const { type, sdp } = pc.localDescription!
    socket.send(JSON.stringify({ type, sdp }))
  }
  async function signal(data: string) {
    if (data === 'ready') {
      if (initiator) {
        attach(pc.createDataChannel('habit'))
        await pc.setLocalDescription(await pc.createOffer())
        await publish()
      }
      return
    }
    const remote = JSON.parse(data)
    if (remote.type !== (initiator ? 'answer' : 'offer')) throw new Error('Unexpected signal')
    await pc.setRemoteDescription(remote)
    if (!initiator) {
      await pc.setLocalDescription(await pc.createAnswer())
      await publish()
    }
  }
  socket.onmessage = (e) => void signal(e.data).catch(pending.reject)
  try {
    return await pending.promise
  } finally {
    clearTimeout(timeout)
    socket.close()
  }
}

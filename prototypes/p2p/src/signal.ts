import { WebSocketServer, type WebSocket } from 'ws'
import { once } from 'node:events'

// Local experiment only. One randomly named room, two peers, no persistence.
export async function rendezvous() {
  const path = '/' + crypto.randomUUID()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path, maxPayload: 16384 })
  const signals: string[] = []
  const room = new Set<WebSocket>()
  server.on('connection', (socket) => {
    if (room.size >= 2) return socket.close()
    room.add(socket)
    socket.on('close', () => room.delete(socket))
    socket.on('error', () => socket.terminate())
    socket.on('message', (message) => {
      try {
        const { type, sdp } = JSON.parse(message.toString())
        if (!['offer', 'answer'].includes(type) || typeof sdp !== 'string') return socket.close()
        signals.push(type)
        for (const other of room) if (other !== socket) other.send(JSON.stringify({ type, sdp }))
      } catch {
        socket.close()
      }
    })
    if (room.size === 2) for (const client of room) client.send('ready')
  })
  await once(server, 'listening')
  const address = server.address()
  if (typeof address !== 'object' || !address) throw new Error('No listener')
  return {
    url: 'ws://127.0.0.1:' + address.port + path,
    signals,
    close: () => {
      for (const socket of room) socket.terminate()
      server.close()
    },
  }
}

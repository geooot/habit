import { websocketTraffic } from './websocket.ts'
import type { Telemetry } from '@habit/telemetry'
import { storageRequest } from './storage.ts'
import { agentGuide } from './llms.ts'
import { agentRelay } from './agents.ts'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

type Options = {
  telemetry?: Telemetry
  host?: string
  port?: number
  origin?: string
  webRoot?: string
  storageSocket?: string
  maxRooms?: number
  roomTtlMs?: number
  attemptsPerMinute?: number
  agentPairMs?: number
  agentSessionMs?: number
}

type Room = {
  end?: ReturnType<Telemetry['operation']>
  peers: WebSocket[]
  timer: NodeJS.Timeout
  offerer?: WebSocket
  answered?: boolean
}

function parseSignal(text: string) {
  const value: unknown = JSON.parse(text)
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== 2 ||
    !('type' in value) ||
    (value.type !== 'offer' && value.type !== 'answer') ||
    !('sdp' in value) ||
    typeof value.sdp !== 'string' ||
    !value.sdp.trim()
  )
    throw new Error('Invalid signal')
  return { type: value.type, sdp: value.sdp }
}

// Tailscale Serve terminates TLS and preserves Host, including nonstandard
// ports. Never take an allowed origin from Origin or X-Forwarded-* itself.
function browserOrigins(host: string | undefined, pinned: string | undefined) {
  if (pinned) return [pinned]
  if (!host || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i.test(host)) return []
  return ['http:', 'https:'].flatMap((scheme) => {
    const value = URL.parse(scheme + '//' + host)
    return value ? [value.origin] : []
  })
}

export async function listen({
  host = '127.0.0.1',
  port = 0,
  telemetry,
  origin,
  storageSocket,
  webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url)),
  maxRooms = 64,
  roomTtlMs = 120_000,
  attemptsPerMinute = 240,
  agentPairMs,
  agentSessionMs,
}: Options = {}) {
  if (origin !== undefined && (!origin.startsWith('https://') || new URL(origin).origin !== origin)) {
    throw new Error('Expected an HTTPS origin without a path')
  }
  const policy = (host: string | undefined) =>
    [
      "default-src 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      [
        "connect-src 'self'",
        ...browserOrigins(host, origin).map((value) => value.replace(/^http/, 'ws')),
      ].join(' '),
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join('; ')

  const agents = agentRelay(maxRooms, agentPairMs, agentSessionMs, telemetry)
  const server = createServer(async (req, res) => {
    const traceparent = telemetry?.request(req, res, 'public')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', policy(req.headers.host))
    if (req.url?.startsWith('/api/storage/'))
      return storageRequest(req, res, storageSocket, origin ?? 'http://' + req.headers.host, traceparent)
    if (req.url === '/mcp') {
      if (
        req.headers.origin !== undefined &&
        !browserOrigins(req.headers.host, origin).includes(req.headers.origin)
      ) {
        res.writeHead(403).end()
        return
      }
      try {
        await agents.handle(req, res)
      } catch {
        if (!res.headersSent) res.writeHead(400)
        res.end()
      }
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    const path = req.url?.split('?')[0]
    if (path === '/llms.txt') {
      // A pinned public origin wins. Otherwise the proxy preserves Host and
      // terminates HTTPS, while local development uses loopback HTTP.
      const [local, secure] = browserOrigins(req.headers.host, origin)
      if (!local) {
        res.writeHead(400).end()
        return
      }
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(local).hostname)
      const body = agentGuide(origin ?? (loopback ? local : secure))
      res
        .writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        })
        .end(req.method === 'HEAD' ? undefined : body)
      return
    }
    const file = ['/', '/goals', '/progress', '/settings'].includes(path ?? '') ? '/index.html' : path
    const type = file && contentTypes[extname(file)]
    if (file && type && /^\/(?:[\w-]+\/)*[\w-]+[\w.-]*$/.test(file)) {
      const body = await readFile(join(webRoot, file)).catch(() => undefined)
      if (body) {
        res
          .writeHead(200, {
            'Content-Type': type,
            'Content-Length': body.length,
            'Cache-Control': file.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
          })
          .end(req.method === 'HEAD' ? undefined : body)
        return
      }
    }
    res.writeHead(404).end()
  })

  const traffic = websocketTraffic(telemetry, 'signaling')
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  const rooms = new Map<string, Room>()
  // Limit the whole private instance. A reverse proxy may present one address
  // for every device, and forwarded IP headers are not trusted.
  let attempts = 0
  let resetAt = Date.now() + 60_000
  server.on('upgrade', (req, socket, head) => {
    const reject = (status: string) => {
      telemetry?.upgrade(parseInt(status, 10))
      return socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n')
    }
    if (Date.now() >= resetAt) {
      attempts = 0
      resetAt = Date.now() + 60_000
    }
    if (++attempts > attemptsPerMinute) return reject('429 Too Many Requests')
    const id = /^\/signal\/([A-Za-z0-9_-]{16,128})$/.exec(req.url ?? '')?.[1]
    const resume = req.url === '/signal/agent/resume'
    if (req.url === '/signal/agent' || resume) {
      if (!req.headers.origin || !browserOrigins(req.headers.host, origin).includes(req.headers.origin))
        return reject('403 Forbidden')
      if (!resume && agents.full()) return reject('503 Service Unavailable')
      sockets.handleUpgrade(req, socket, head, (ws) => {
        agents.attach(ws, resume)
      })
      return
    }
    if (!id) return reject('404 Not Found')
    if (
      req.headers.origin !== undefined &&
      !browserOrigins(req.headers.host, origin).includes(req.headers.origin)
    )
      return reject('403 Forbidden')
    const current = rooms.get(id)
    if (current?.peers.length === 2) return reject('409 Conflict')
    if (!current && rooms.size >= maxRooms) return reject('503 Service Unavailable')

    sockets.handleUpgrade(req, socket, head, (ws) => {
      traffic.open(ws)
      const room: Room = current ?? {
        end: telemetry?.operation('signaling'),
        peers: [],
        timer: setTimeout(() => finish(1008, true), roomTtlMs),
      }
      const finish = (code: number, expired = false) => {
        if (rooms.get(id) !== room) return
        rooms.delete(id)
        room.end?.(expired ? 'timeout' : code !== 1000 ? 'error' : room.answered ? 'success' : 'disconnected')
        clearTimeout(room.timer)
        for (const peer of room.peers) peer.close(code)
      }

      rooms.set(id, room)
      room.peers.push(ws)
      ws.on('close', () => finish(1000))
      ws.on('error', () => finish(1008))
      function invalid() {
        traffic.invalid()
        finish(1008)
      }
      ws.on('message', (data, binary) => {
        const other = room.peers.find((peer) => peer !== ws)
        if (binary || other?.readyState !== WebSocket.OPEN || room.answered) return invalid()
        try {
          const signal = parseSignal(data.toString())
          if (!room.offerer && signal.type === 'offer') room.offerer = ws
          else if (room.offerer === other && signal.type === 'answer') room.answered = true
          else return invalid()
          traffic.send(other, JSON.stringify(signal))
        } catch {
          invalid()
        }
      })
      if (room.peers.length === 2) {
        room.timer.refresh()
        for (const peer of room.peers) traffic.send(peer, 'ready')
      }
    })
  })

  server.listen(port, host)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected an HTTP address')
  return {
    url: `http://${address.family === 'IPv6' ? '[' + address.address + ']' : address.address}:${address.port}`,
    async close() {
      for (const room of rooms.values()) {
        clearTimeout(room.timer)
        room.end?.('cancelled')
      }
      rooms.clear()
      agents.close()
      for (const peer of sockets.clients) peer.terminate()
      const closed = once(sockets, 'close')
      sockets.close()
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
      await closed
    },
  }
}

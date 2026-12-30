import { websocketTraffic } from './websocket.ts'
import type { Telemetry } from '@habit/telemetry'
import { storageRequest } from './storage.ts'
import { agentGuide } from './llms.ts'
import { agentRelay } from './agents.ts'
import { once } from 'node:events'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'

const signalSchema = z.strictObject({
  type: z.enum(['offer', 'answer']),
  sdp: z.string().regex(/\S/),
})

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
  const app = Fastify()
  app.addHook('onRequest', async (request, reply) => {
    const req = request.raw
    const res = reply.raw
    const traceparent = telemetry?.request(req, res, 'public')
    // The SDK and socket proxy write to the raw response as well.
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', policy(req.headers.host))
    if (req.url?.startsWith('/api/storage/')) {
      reply.hijack()
      storageRequest(req, res, storageSocket, origin ?? 'http://' + req.headers.host, traceparent)
    }
  })

  // The MCP transport consumes the original request stream, including its own body limit.
  app.register(async (mcp) => {
    mcp.removeAllContentTypeParsers()
    mcp.addContentTypeParser('*', (_request, stream, done) => done(null, stream))
    mcp.all('/mcp', async (request, reply) => {
      const req = request.raw
      if (req.url !== '/mcp') return reply.code(404).send()
      if (
        req.headers.origin !== undefined &&
        !browserOrigins(req.headers.host, origin).includes(req.headers.origin)
      )
        return reply.code(403).send()
      reply.hijack()
      try {
        await agents.handle(req, reply.raw)
      } catch {
        if (!reply.raw.headersSent) reply.raw.writeHead(400)
        reply.raw.end()
      }
    })
  })

  app.get('/llms.txt', (request, reply) => {
    const [local, secure] = browserOrigins(request.headers.host, origin)
    if (!local) return reply.code(400).send()
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(local).hostname)
    return agentGuide(origin ?? (loopback ? local : secure))
  })

  await app.register(fastifyStatic, {
    root: webRoot,
    serve: false,
    cacheControl: false,
    setHeaders(reply) {
      reply.header(
        'Cache-Control',
        reply.request.url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      )
    },
  })
  for (const path of ['/', '/goals', '/progress', '/settings'])
    app.get(path, (_request, reply) => reply.sendFile('index.html'))
  app.get('/*', (request, reply) => {
    const file = request.url.split('?')[0].slice(1)
    if (!/^(?:[\w-]+\/)*[\w-][\w.-]*\.(?:html|js|css|webmanifest|png|jpg|svg|woff2|wasm)$/.test(file))
      return reply.code(404).send()
    return reply.sendFile(file)
  })
  app.setNotFoundHandler((request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return reply.header('Allow', 'GET, HEAD').code(405).send()
    return reply.code(404).send()
  })

  const traffic = websocketTraffic(telemetry, 'signaling')
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  const rooms = new Map<string, Room>()
  // Limit the whole private instance. A reverse proxy may present one address
  // for every device, and forwarded IP headers are not trusted.
  let attempts = 0
  let resetAt = Date.now() + 60_000
  app.server.on('upgrade', (req, socket, head) => {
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
          const signal = signalSchema.parse(JSON.parse(data.toString()))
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

  const url = await app.listen({ port, host })
  return {
    url,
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
      await app.close()
      await closed
    },
  }
}

import { websocketTraffic } from './websocket.ts'
import type { Telemetry } from '@habit/telemetry'
import { agentGuide } from './llms.ts'
import { agentRelay } from './agents.ts'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import websocket from '@fastify/websocket'
import { matchesGlob } from 'node:path'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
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
  const agents = agentRelay(maxRooms, agentPairMs, agentSessionMs, telemetry)
  const app = Fastify()
  await app.register(websocket, {
    options: { maxPayload: 64 * 1024 },
    preClose(done) {
      for (const peer of this.websocketServer.clients) peer.terminate()
      this.websocketServer.close(done)
    },
  })
  await app.register(helmet, {
    strictTransportSecurity: false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: [
          "'self'",
          (req) =>
            browserOrigins(req.headers.host, origin)
              .map((value) => value.replace(/^http/, 'ws'))
              .join(' '),
        ],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
      },
    },
  })
  await app.register(rateLimit, { global: false })
  // One budget for all upgrades, independent of proxy addresses or forwarded headers.
  app.addHook(
    'onRequest',
    app.rateLimit({
      max: attemptsPerMinute,
      timeWindow: '1 minute',
      keyGenerator: () => 'instance',
      allowList: (request) => !request.ws,
    }),
  )
  app.addHook('onRequest', async (request, reply) => {
    reply.raw.setHeader('Cache-Control', 'no-store')
    if (!request.ws) return telemetry?.request(request.raw, reply.raw)
    if (request.method !== 'GET' || !request.routeOptions.url?.startsWith('/signal/'))
      return reply.code(404).send()
  })
  app.addHook('onResponse', async (request, reply) => {
    if (request.ws && reply.statusCode >= 400) telemetry?.upgrade(reply.statusCode)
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
    allowedPath: (file) => matchesGlob(file, '**/*.{html,js,css,webmanifest,png,jpg,svg,woff2,wasm}'),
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
  app.setNotFoundHandler((request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return reply.header('Allow', 'GET, HEAD').code(405).send()
    return reply.code(404).send()
  })

  const traffic = websocketTraffic(telemetry, 'signaling')
  const rooms = new Map<string, Room>()
  for (const path of ['/signal/agent', '/signal/agent/resume']) {
    const resume = path === '/signal/agent/resume'
    app.get(
      path,
      {
        websocket: true,
        preValidation: async (request, reply) => {
          if (!request.ws || request.url !== path) return reply.code(404).send()
          const headers = request.headers
          if (!headers.origin || !browserOrigins(headers.host, origin).includes(headers.origin))
            return reply.code(403).send()
          if (!resume && agents.full()) return reply.code(503).send()
        },
      },
      (ws) => agents.attach(ws, resume),
    )
  }

  app.get<{ Params: { id: string } }>(
    '/signal/:id',
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const { id } = request.params
        if (!request.ws || request.url !== '/signal/' + id || !/^[A-Za-z0-9_-]{16,128}$/.test(id))
          return reply.code(404).send()
        const headers = request.headers
        if (headers.origin !== undefined && !browserOrigins(headers.host, origin).includes(headers.origin))
          return reply.code(403).send()
        const current = rooms.get(id)
        if (current?.peers.length === 2) return reply.code(409).send()
        if (!current && rooms.size >= maxRooms) return reply.code(503).send()
      },
    },
    (ws, request) => {
      const { id } = request.params
      const current = rooms.get(id)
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
    },
  )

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
      await app.close()
    },
  }
}

import { maxPairFrames } from '@habit/client/mail'
import { mailboxes } from './mailbox.ts'
import { websocketTraffic } from './websocket.ts'
import type { Telemetry } from '@habit/telemetry'
import { agentGuide } from './llms.ts'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import websocket from '@fastify/websocket'
import { matchesGlob } from 'node:path'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

const pairRoom = /^habit-pair-v2-[\w-]{43}$/
const recoveryRoom = /^habit-recovery-v1-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

type Options = {
  telemetry?: Telemetry
  host?: string
  port?: number
  origin?: string
  webRoot?: string
  maxRooms?: number
  mailboxPath?: string
  roomTtlMs?: number
  attemptsPerMinute?: number
}

type Room = {
  end?: ReturnType<Telemetry['operation']>
  peers: WebSocket[]
  timer: NodeJS.Timeout
  exchanged?: boolean
  matched?: () => void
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
  mailboxPath = ':memory:',
  maxRooms = 64,
  roomTtlMs = 120_000,
  attemptsPerMinute = 240,
}: Options = {}) {
  if (origin !== undefined && (!origin.startsWith('https://') || new URL(origin).origin !== origin)) {
    throw new Error('Expected an HTTPS origin without a path')
  }
  const app = Fastify()
  await app.register(websocket, {
    options: { maxPayload: 16 * 1024 },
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
    if (!request.ws) {
      const { host, origin: source } = request.headers
      if (request.routeOptions.url === '/mailbox' && source && !browserOrigins(host, origin).includes(source))
        return reply.code(403).send()
      return telemetry?.request(request.raw, reply.raw)
    }
    if (request.method !== 'GET' || !request.routeOptions.url?.startsWith('/signal/'))
      return reply.code(404).send()
  })
  app.addHook('onResponse', async (request, reply) => {
    if (request.ws && reply.statusCode >= 400) telemetry?.upgrade(reply.statusCode)
  })

  mailboxes(app, mailboxPath, telemetry)
  app.get('/llms.txt', (request, reply) => {
    const [local, secure] = browserOrigins(request.headers.host, origin)
    if (!local) return reply.code(400).send()
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(local).hostname)
    return agentGuide(origin ?? (loopback ? local : secure))
  })

  await app.register(fastifyStatic, {
    root: webRoot,
    allowedPath: (file) =>
      /^\/?habit\.mjs(?:\.sha256)?$/.test(file) ||
      matchesGlob(file, '**/*.{html,js,css,webmanifest,png,jpg,svg,woff2,wasm}'),
    cacheControl: false,
    // Nix normalizes mtimes, so same-size releases share both static file
    // validators. Always send the current shell, worker and CLI on revalidation.
    etag: false,
    lastModified: false,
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

  const channels = {
    pairing: websocketTraffic(telemetry, 'pairing'),
    recovery: websocketTraffic(telemetry, 'recovery'),
  }
  const rooms = new Map<string, Room>()
  app.get<{ Params: { id: string } }>(
    '/signal/:id',
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const { id } = request.params
        if (!request.ws || request.url !== '/signal/' + id || (!pairRoom.test(id) && !recoveryRoom.test(id)))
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
      const channel = pairRoom.test(id) ? 'pairing' : 'recovery'
      const traffic = channels[channel]
      traffic.open(ws)
      const room: Room = current ?? {
        end: telemetry?.operation('signaling', channel),
        matched: channel === 'pairing' ? telemetry?.pairingStarted() : undefined,
        peers: [],
        timer: setTimeout(() => finish(1008, true), roomTtlMs),
      }
      const finish = (code: number, expired = false) => {
        if (rooms.get(id) !== room) return
        rooms.delete(id)
        room.end?.(
          expired ? 'timeout' : code !== 1000 ? 'error' : room.exchanged ? 'exchanged' : 'disconnected',
        )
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
      let frames = 0
      ws.on('message', (data, binary) => {
        const other = room.peers.find((peer) => peer !== ws)
        if (binary || other?.readyState !== WebSocket.OPEN) return invalid()
        const frame = data.toString()
        if (channel === 'pairing') {
          // One ephemeral public key, then opaque authenticated frames. Allow
          // enough queued data for the largest signed directory.
          if (
            ++frames > maxPairFrames + 1 ||
            other.bufferedAmount > maxPairFrames * 16384 ||
            !(frames === 1 ? /^[\w-]{87}$/ : /^[\w-]{22,16384}$/).test(frame)
          )
            return invalid()
        } else if (other.bufferedAmount > 65536) return invalid()
        room.exchanged = true
        traffic.send(other, frame)
      })
      if (room.peers.length === 2) {
        room.matched?.()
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
      await app.close()
    },
  }
}

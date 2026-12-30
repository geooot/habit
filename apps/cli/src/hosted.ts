import type { Telemetry } from '@habit/telemetry'
import { chmod, lstat, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { z } from 'zod'
import {
  connect,
  endpoint,
  enroll,
  enrollment,
  pairingCode,
  pairingRoom,
  sameSigningKey,
  type HostedReservation,
  type Installation,
} from '@habit/client'
import { checkStorage, listenForPeers } from './listeners.ts'

const ownerSchema = z.strictObject({
  accountId: z.string().min(1).max(128),
  ownerId: z.uuid(),
  signing: z.strictObject({
    kty: z.literal('EC'),
    crv: z.literal('P-256'),
    x: z.string().length(43),
    y: z.string().length(43),
  }),
})

async function readOwner(req: IncomingMessage) {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > 2048) throw new Error('Request too large')
  }
  return ownerSchema.parse(JSON.parse(body))
}

export async function hostStorage(
  origin: string,
  path: string,
  current: () => Installation | undefined,
  save: (next: Installation) => Promise<void>,
  signal: AbortSignal,
  telemetry?: Telemetry,
) {
  endpoint(origin, 'storage-setup-validation')
  const existing = current()
  if (existing) checkStorage(existing)
  let pending: { token: string; stop: AbortController } | undefined
  let task: Promise<void> | undefined
  let listeners: Promise<void> | undefined
  let attempts = 0
  let reset = 0
  async function persist(next: Installation) {
    checkStorage(next)
    await save(next)
  }
  function resume() {
    if (!listeners && current() && !signal.aborted)
      listeners = listenForPeers(origin, () => current()!, persist, signal, undefined, telemetry)
  }

  const api = createServer({ requestTimeout: 5000 }, async (req, res) => {
    telemetry?.request(req, res, 'socket')
    function reply(status: number, value?: unknown) {
      res
        .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(value))
    }
    if (req.method === 'GET' && req.url === '/api/storage/status') {
      const profile = current()?.profile
      return reply(
        200,
        profile
          ? { status: 'paired', deviceId: profile.deviceId }
          : { status: pending ? 'busy' : 'available' },
      )
    }
    if (req.method === 'DELETE' && req.url === '/api/storage/pairings/current') {
      if (!pending || req.headers.authorization !== 'Bearer ' + pending.token) return reply(403)
      if (current()) return reply(409)
      pending.stop.abort()
      return reply(204)
    }
    if (req.method !== 'POST' || req.url !== '/api/storage/pairings') return reply(404)
    if (Date.now() >= reset) {
      attempts = 0
      reset = Date.now() + 60000
    }
    if (++attempts > 20) return reply(429)
    const owner = await readOwner(req).catch(() => undefined)
    if (!owner) return reply(400)
    if (current() || pending) return reply(409)
    const stop = new AbortController()
    const token = crypto.randomUUID()
    pending = { stop, token }
    res.on('close', () => {
      if (!res.writableFinished) stop.abort()
    })
    const expiresAt = Date.now() + 120000
    const session = AbortSignal.any([stop.signal, signal, AbortSignal.timeout(120000)])
    const end = telemetry?.operation('pairing')
    task = (async () => {
      try {
        const keys = await enrollment(new URL(origin).host.slice(0, 48), 'sync')
        const code = pairingCode()
        const link = await connect(origin, await pairingRoom(code), false, session, 120000, () => {
          reply(201, { token, code, expiresAt, peer: keys.public } satisfies HostedReservation)
        })
        try {
          await enroll(
            keys,
            link,
            async ({ sponsor }) =>
              sponsor.accountId === owner.accountId &&
              sponsor.ownerId === owner.ownerId &&
              sameSigningKey(sponsor.signing, owner.signing),
            async (next) => {
              session.throwIfAborted()
              await persist(next)
            },
          )
        } finally {
          link.close()
        }
        end?.('success')
      } catch {
        end?.(stop.signal.aborted || signal.aborted ? 'cancelled' : session.aborted ? 'timeout' : 'error')
        if (!res.headersSent) reply(503)
        // Either side can abandon a pending session. A saved profile always wins.
      } finally {
        pending = undefined
        resume()
      }
    })()
  })
  // The private profile lock is held for the lifetime of this socket.
  const previous = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (previous) {
    if (!previous.isSocket()) throw new Error('Storage socket path is occupied by a file.')
    await unlink(path)
  }
  api.listen(path)
  await once(api, 'listening')
  try {
    await chmod(path, 0o660)
    resume()
    if (!signal.aborted) await once(signal, 'abort')
  } finally {
    api.close()
    api.closeAllConnections()
    await task
    await listeners
  }
}

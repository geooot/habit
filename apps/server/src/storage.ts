import { request, type IncomingMessage, type ServerResponse } from 'node:http'

export function storageRequest(
  req: IncomingMessage,
  res: ServerResponse,
  socketPath: string | undefined,
  origin: string,
  traceparent?: string,
) {
  const route = req.method + ' ' + req.url
  if (
    !socketPath ||
    ![
      'GET /api/storage/status',
      'POST /api/storage/pairings',
      'DELETE /api/storage/pairings/current',
    ].includes(route)
  ) {
    res.writeHead(404).end()
    return
  }
  if (req.method !== 'GET') {
    if (req.headers.origin !== origin) {
      res.writeHead(403).end()
      return
    }
    if (req.headers['content-type'] !== 'application/json') {
      res.writeHead(415).end()
      return
    }
  }
  const size = Number(req.headers['content-length'] ?? 0)
  if (req.headers['transfer-encoding'] || size > 2048 || (req.method !== 'POST' && size)) {
    res.writeHead(413).end()
    return
  }
  const upstream = request(
    {
      socketPath,
      path: req.url,
      method: req.method,
      agent: false,
      headers: {
        'content-length': size,
        ...(traceparent ? { traceparent } : {}),
        ...(req.method === 'DELETE' ? { authorization: req.headers.authorization ?? '' } : {}),
      },
    },
    (response) => {
      res.writeHead(response.statusCode ?? 503, { 'Content-Type': 'application/json' })
      response.on('error', () => res.destroy())
      response.pipe(res)
    },
  )
  upstream.setTimeout(8000, () => upstream.destroy())
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(503).end()
  })
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
}

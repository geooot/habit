import { createServer } from 'node:http'
import { once } from 'node:events'
import { SignJWT } from 'jose'
import postgres from 'postgres'
import sirv from 'sirv'
import { Body, Envelope, compatible } from './model.ts'

const devices = new Map([['cli', 'alice'], ['web', 'alice'], ['import', 'alice'], ['other', 'bob']])

export async function start() {
  if (!process.env.SOURCE || !process.env.SIGNING_KEY) throw Error('Run inside local.sh')
  const sql = postgres(process.env.SOURCE)
  const secret = Buffer.from(process.env.SIGNING_KEY, 'base64url')
  let files = sirv('dist')
  const revoked = new Set<string>()
  const dropReply = new Set<string>()

  async function write(account: string, input: unknown) {
    const op = Envelope.parse(input)
    const { id, version, expected, body } = op
    return sql.begin(async tx => {
      // Serialize the tiny fixture, including empty-slot and receipt checks.
      await tx`LOCK TABLE records IN SHARE ROW EXCLUSIVE MODE`
      const [prior] = await tx`SELECT result, payload = ${tx.json(op)} AS matches FROM receipts
        WHERE account_id=${account} AND operation=${version}`
      if (prior) return prior.matches ? prior.result : 'reused'

      const [old] = await tx`SELECT * FROM records WHERE id=${id}`
      let decoded: unknown
      try { decoded = JSON.parse(body) } catch { decoded = null }
      const next = Body.safeParse(decoded).data
      let reason = ''
      if (!next) reason = 'invalid fields'
      else if (old && old.account_id !== account) reason = 'unavailable id'
      else if ((old?.version ?? null) !== expected) reason = 'stale version'
      else if (old && !compatible(JSON.parse(old.body), next)) reason = 'incompatible correction'
      else if (!old && next.kind !== 'metric' && next.deleted) reason = 'missing entry'
      else if (next.kind === 'reading') {
        const [metric] = await tx`SELECT body FROM records WHERE account_id=${account} AND id=${next.metric}`
        if (!metric || JSON.parse(metric.body).kind !== 'metric') reason = 'unknown metric'
        const [collision] = await tx`SELECT id FROM records WHERE account_id=${account} AND id<>${id}
          AND ((body::jsonb @> ${tx.json({ metric: next.metric, day: next.day, deleted: false })})
            OR (body::jsonb->'origin' = ${tx.json(next.origin ?? null)})) LIMIT 1`
        if (collision) reason = 'duplicate window or origin'
      }
      const result = reason ? 'review' : 'accepted'
      if (reason) {
        await tx`INSERT INTO reviews VALUES (${crypto.randomUUID()}, ${account}, ${JSON.stringify(op)}, ${reason})`
      } else {
        await tx`INSERT INTO records VALUES (${id}, ${account}, ${version}, ${body})
          ON CONFLICT (id) DO UPDATE SET body=excluded.body, version=excluded.version`
      }
      await tx`INSERT INTO receipts VALUES (${account}, ${version}, ${tx.json(op)}, ${result})`
      return result
    })
  }

  const server = createServer(async (req, res) => {
    if (req.headers.host !== '127.0.0.1:54173') return void res.writeHead(403).end()
    if (req.method === 'GET') return files(req, res)
    const device = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? ''
    const account = devices.get(device)
    if (!account || revoked.has(device)) return void res.writeHead(401).end()
    try {
      if (req.url === '/token') {
        const token = await new SignJWT().setProtectedHeader({ alg: 'HS256', kid: 'test' })
          .setSubject(account).setAudience('habit').setIssuedAt().setExpirationTime('90s').sign(secret)
        res.end(JSON.stringify({ endpoint: 'http://127.0.0.1:58080', token }))
      } else if (req.url === '/write') {
        let data = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          data += chunk
          if (data.length > 65536) return void res.writeHead(413).end()
        }
        const status = await write(account, JSON.parse(data))
        if (dropReply.delete(device)) return res.destroy()
        if (status === 'reused') return void res.writeHead(409).end()
        res.end(JSON.stringify({ status }))
      } else res.writeHead(404).end()
    } catch (error) {
      console.error(error)
      res.writeHead(500).end()
    }
  })
  server.listen(54173, '127.0.0.1')
  await once(server, 'listening')
  return { revoked, dropReply, serve: (dir: string) => { files = sirv(dir) }, async close() {
    server.close()
    server.closeAllConnections()
    await sql.end()
  } }
}

if (import.meta.main) {
  await start()
  console.log('Serving http://127.0.0.1:54173')
}

import { DatabaseSync } from 'node:sqlite'
import type { MailboxChanges, Telemetry } from '@habit/telemetry'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireCapability } from '@habit/client'
import {
  digest,
  maxUpdate,
  maxDirectory,
  maxVector,
  readDirectory,
  readMail,
  retention,
  type Mail,
} from '@habit/client/mail'

const body = z.strictObject({
  box: z.string().regex(/^[\w-]{43}$/),
  device: z.string().max(36),
  revision: z.number().int().positive(),
  directory: z.string().max(maxDirectory).optional(),
  proof: z.string().max(2048),
  vector: z
    .string()
    .max(maxVector)
    .regex(/^[\w-]+$/)
    .optional(),
  update: z
    .string()
    .max(maxUpdate)
    .regex(/^[\w-]*$/)
    .optional(),
})

type Directory = Awaited<ReturnType<typeof readDirectory>>
type RecordRow = { signed: string; revision: number }
function active(directory: Directory) {
  return directory.members
    .filter(
      ({ device }) => !device.revokedAt && (!device.expiresAt || Date.parse(device.expiresAt) > Date.now()),
    )
    .map((m) => m.device.deviceId)
}

export function mailboxes(app: FastifyInstance, path: string, telemetry?: Telemetry) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA synchronous=FULL;
    PRAGMA secure_delete=ON;
    PRAGMA max_page_count=131072;
    CREATE TABLE IF NOT EXISTS accounts(box TEXT PRIMARY KEY,signed TEXT NOT NULL,revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS queue(box TEXT, sender TEXT, recipient TEXT, nonce TEXT,
      created INTEGER, proof TEXT, payload TEXT NOT NULL, PRIMARY KEY(box,sender,recipient,nonce));
    CREATE INDEX IF NOT EXISTS ordered_inbox ON queue(box,recipient);
    CREATE INDEX IF NOT EXISTS queue_expiry ON queue(created);
    CREATE TABLE IF NOT EXISTS receipts(box TEXT,sender TEXT,recipient TEXT,proof TEXT,
      created INTEGER,PRIMARY KEY(box,sender,recipient));
    CREATE INDEX IF NOT EXISTS receipt_expiry ON receipts(created);
    CREATE TABLE IF NOT EXISTS vectors(box TEXT,device TEXT,proof TEXT,vector TEXT,
      PRIMARY KEY(box,device));
    CREATE TABLE IF NOT EXISTS requests(nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL);
  `)
  // Upgrade outstanding snapshot deliveries in place. A full encrypted
  // update is also a valid first delta for an empty journal.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='posts'").get()) {
    db.exec(`
      BEGIN IMMEDIATE;
      INSERT OR IGNORE INTO queue
        SELECT box,sender,recipient,nonce,created,proof,payload FROM posts JOIN deliveries USING(box,sender)
        WHERE receipt IS NULL AND payload IS NOT NULL;
      INSERT OR IGNORE INTO receipts
        SELECT box,sender,recipient,receipt,created FROM posts JOIN deliveries USING(box,sender)
        WHERE receipt IS NOT NULL;
      DROP TABLE deliveries;
      DROP TABLE posts;
      COMMIT;
    `)
  }
  const metrics = telemetry?.mailbox(() => {
    // octet_length uses SQLite's stored byte length without reading the encrypted payload.
    const row = db
      .prepare(
        'SELECT count(*) AS packets, coalesce(sum(octet_length(payload)),0) AS bytes, min(created) AS oldest FROM queue',
      )
      .get()!
    return {
      packets: Number(row.packets),
      bytes: Number(row.bytes),
      oldest: row.oldest === null ? null : Number(row.oldest),
    }
  })
  function expire() {
    // Later packets may depend on a missing prefix. Invalidate the stream
    // together so its sender can rebuild from the last committed vector.
    const expired = db
      .prepare(`DELETE FROM queue WHERE (box,sender,recipient) IN
      (SELECT box,sender,recipient FROM queue WHERE created<=?)`)
      .run(Date.now() - retention)
    db.prepare('DELETE FROM receipts WHERE created<=?').run(Date.now() - retention)
    return Number(expired.changes)
  }
  const prune = () => {
    const expired = expire()
    metrics?.committed({ expired })
    db.prepare('DELETE FROM requests WHERE expires <= ?').run(Date.now())
  }
  prune()
  const timer = setInterval(prune, 60000)
  timer.unref()
  app.addHook('onClose', async () => {
    clearInterval(timer)
    metrics?.close()
    db.close()
  })

  function lookup(box: string) {
    return db.prepare('SELECT signed,revision FROM accounts WHERE box=?').get(box) as RecordRow | undefined
  }
  function tails(box: string, device: string) {
    const rows = db
      .prepare(`SELECT recipient,nonce FROM queue WHERE rowid IN
      (SELECT max(rowid) FROM queue WHERE box=? AND sender=? GROUP BY recipient)`)
      .all(box, device)
    return Object.fromEntries(rows.map((row) => [String(row.recipient), String(row.nonce)]))
  }
  function exchange(
    changes: MailboxChanges,
    mail: Mail,
    directory: Directory,
    signed: string,
    proof: string,
    update: string | undefined,
    vector: string | undefined,
    current?: RecordRow,
  ) {
    const { box, device, post, ack, reset, nonce } = mail
    if (lookup(box)?.signed !== current?.signed) return 409
    const devices = active(directory)
    if (!devices.includes(device)) return 403
    if (!db.prepare('INSERT OR IGNORE INTO requests VALUES(?,?)').run(nonce, mail.at + 120001).changes)
      return 409
    if (signed !== current?.signed) {
      if (!current && Number(db.prepare('SELECT count(*) AS n FROM accounts').get()!.n) >= 1024) return 507
      db.prepare('INSERT OR REPLACE INTO accounts VALUES(?,?,?)').run(box, signed, directory.revision)
    }
    // Revocation and expiry remove pending deliveries in both directions.
    const ids = JSON.stringify(devices)
    changes.expired = expire()
    for (const table of ['queue', 'receipts']) {
      const deleted = db
        .prepare(`DELETE FROM ${table} WHERE box=? AND (sender NOT IN (SELECT value FROM json_each(?)) OR
        recipient NOT IN (SELECT value FROM json_each(?)))`)
        .run(box, ids, ids)
      if (table === 'queue') changes.removed = Number(deleted.changes)
    }
    db.prepare('DELETE FROM vectors WHERE box=? AND device NOT IN (SELECT value FROM json_each(?))').run(
      box,
      ids,
    )
    if (mail.revision !== directory.revision) return { directory: signed, receipts: [], tails: {} }
    if (reset) {
      // Discard only the failed stream and its dependent suffix. Never issue
      // a receipt. Missing tails trigger ordinary sender reconciliation.
      if (!vector || ack || post || reset.sender === device) return 403
      const head = db
        .prepare('SELECT nonce FROM queue WHERE box=? AND sender=? AND recipient=? ORDER BY rowid LIMIT 1')
        .get(box, reset.sender, device)
      if (head?.nonce !== reset.nonce) return 409
      const deleted = db
        .prepare('DELETE FROM queue WHERE box=? AND sender=? AND recipient=?')
        .run(box, reset.sender, device)
      changes.reset = Number(deleted.changes)
    }
    if (vector) db.prepare('INSERT OR REPLACE INTO vectors VALUES(?,?,?,?)').run(box, device, proof, vector)
    if (ack) {
      const deleted = db
        .prepare(`DELETE FROM queue WHERE rowid=(
        SELECT min(rowid) FROM queue WHERE box=? AND sender=? AND recipient=?) AND nonce=? RETURNING created`)
        .get(box, ack.sender, device, ack.nonce)
      if (deleted) {
        changes.acknowledgedAfterMs = Date.now() - Number(deleted.created)
        db.prepare('INSERT OR REPLACE INTO receipts VALUES(?,?,?,?,?)').run(
          box,
          ack.sender,
          device,
          proof,
          Date.now(),
        )
      }
    }
    const outgoing = tails(box, device)
    if (post) {
      const recipient = post.recipient
      if (!recipient || recipient === device || !devices.includes(recipient)) return 403
      if (outgoing[recipient] !== post.previous) return 409
      const used = db
        .prepare('SELECT sum(length(payload)) AS n,count(*) AS total FROM queue WHERE box=?')
        .get(box)
      if (Number(used?.n) + update!.length > 64 * 1024 * 1024 || Number(used?.total) >= 8192) return 507
      db.prepare('INSERT INTO queue VALUES(?,?,?,?,?,?,?)').run(
        box,
        device,
        recipient,
        nonce,
        Date.now(),
        proof,
        update!,
      )
      changes.queued = 1
      outgoing[recipient] = nonce
    }
    const packet = db
      .prepare(`SELECT sender,proof,payload AS "update" FROM queue
      WHERE box=? AND recipient=? ORDER BY rowid LIMIT 1`)
      .get(box, device)
    const receipts = db
      .prepare('SELECT recipient AS device, proof FROM receipts WHERE box=? AND sender=?')
      .all(box, device)
    const vectors =
      mail.prepare && !packet
        ? db.prepare('SELECT device,proof,vector FROM vectors WHERE box=? AND device<>?').all(box, device)
        : undefined
    return { packet, receipts, tails: outgoing, vectors }
  }

  app.post(
    '/mailbox',
    {
      bodyLimit: maxUpdate + maxDirectory + maxVector + 8192,
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const parsed = body.safeParse(req.body)
      if (!parsed.success) return reply.code(400).send()
      const { box, device, proof, update, revision, vector } = parsed.data
      const current = lookup(box)
      const signed = current && current.revision >= revision ? current.signed : parsed.data.directory
      if (!signed) return reply.code(428).send()
      let directory: Directory
      let mail: Mail
      try {
        directory = await readDirectory(box, signed)
        if (
          directory.revision !== Math.max(current?.revision ?? 0, revision) ||
          (parsed.data.directory && revision === directory.revision && parsed.data.directory !== signed)
        )
          return reply.code(409).send()
        const sender = directory.members.find((m) => m.device.deviceId === device)!
        requireCapability(sender.device, directory.accountId, 'sync')
        mail = await readMail(sender.signing, box, device, proof)
        if (mail.protocol !== 2) return reply.code(426).send()
        if (
          mail.revision !== revision ||
          (vector === undefined ? !!mail.vector : mail.vector !== (await digest(vector))) ||
          Math.abs(mail.at - Date.now()) > 120000 ||
          (update === undefined ? !!mail.post : mail.post?.hash !== (await digest(update)))
        )
          return reply.code(403).send()
      } catch {
        return reply.code(403).send()
      }
      try {
        db.exec('BEGIN IMMEDIATE')
        const changes: MailboxChanges = {}
        const result = exchange(changes, mail, directory, signed, proof, update, vector, current)
        if (typeof result === 'number') {
          db.exec('ROLLBACK')
          return reply.code(result).send()
        }
        db.exec('COMMIT')
        metrics?.committed(changes)
        return result
      } catch {
        if (db.isTransaction) db.exec('ROLLBACK')
        return reply.code(507).send()
      }
    },
  )
}

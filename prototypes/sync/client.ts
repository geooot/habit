import { Schema, Table, column, type CommonPowerSyncDatabase as DB } from '@powersync/common'
import { Body, compatible, Envelope } from './model.ts'

export const makeSchema = (upgrade = false) => new Schema({
  records: new Table({ account_id: column.text, version: column.text, body: column.text,
    ...(upgrade ? { note: column.text } : {}) },
    { trackMetadata: true, trackPrevious: { columns: ['version'] } }),
  reviews: new Table({ account_id: column.text, attempt: column.text, reason: column.text })
})

type Row = { id: string, version: string, body: string }
export async function state(db: DB) {
  const records = (await db.getAll<Row>('SELECT id, version, body FROM records ORDER BY id'))
    .map(row => ({ ...row, body: Body.parse(JSON.parse(row.body)) }))
  return {
    records, reviews: await db.getAll<{ id: string, reason: string, attempt: string }>('SELECT * FROM reviews ORDER BY id'),
    pending: (await db.getUploadQueueStats()).count,
    lastSync: db.currentStatus.lastSyncedAt ?? null
  }
}

// A caller may supply a stable UUID for a retried creation. Each mutation
// has exactly one SDK CRUD entry, with a client-generated version as receipt key.
export async function save(db: DB, input: Body, id: string = crypto.randomUUID(),
  expected: string | null = null, version = expected === null ? id : crypto.randomUUID()) {
  const body = Body.parse(input)
  const data = JSON.stringify(body)
  Envelope.parse({ id, expected, version, body: data, schema: 1 })
  const metadata = JSON.stringify({ schema: 1, expected })
  await db.writeTransaction(async tx => {
    const old = await tx.getOptional<Row>('SELECT * FROM records WHERE id = ?', [id])
    if (old?.version === version && old.body === data) return
    if (old && (old.body === data || old.version === version)) throw Error('Unchanged body or version')
    if ((old?.version ?? null) !== expected || (old && !compatible(JSON.parse(old.body), body))) {
      throw Error('Stale or incompatible local write')
    }
    if (body.kind === 'reading') {
      const metric = await tx.getOptional<Row>('SELECT body FROM records WHERE id = ?', [body.metric])
      if (!metric || JSON.parse(metric.body).kind !== 'metric') throw Error('Unknown metric')
    }
    if (old) {
      await tx.execute('UPDATE records SET body=?, version=?, _metadata=? WHERE id=?',
        [data, version, metadata, id])
    } else {
      await tx.execute('INSERT INTO records(id, body, version, _metadata) VALUES(?,?,?,?)',
        [id, data, version, metadata])
    }
  })
  return { id, version }
}

export const api = 'http://127.0.0.1:54173'
export async function post(device: string, route: string, data = {}) {
  const response = await fetch(api + route, {
    method: 'POST', headers: { Authorization: 'Bearer ' + device, 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.timeout(5000)
  })
  if (!response.ok) throw Error('Habit API ' + response.status)
  return response.json()
}

export async function upload(db: DB, device: string) {
  await db.waitForReady()
  const tx = await db.getNextCrudTransaction()
  if (!tx) return
  const [op] = tx.crud
  if (tx.crud.length !== 1 || op.table !== 'records' || !op.metadata ||
      !op.opData?.version || !op.opData.body) throw Error('Unsupported transaction')
  const { schema, expected } = JSON.parse(op.metadata)
  if ((op.previousValues?.version ?? null) !== expected) throw Error('Missing previous version')
  const result = await post(device, '/write', {
    schema, expected, id: op.id, version: op.opData.version, body: op.opData.body
  })
  if (!['accepted', 'review'].includes(result.status)) throw Error('No durable receipt')
  await tx.complete()
  return result.status
}

// Explicit, bounded sync for short-lived processes. A previous first-sync
// timestamp alone cannot prove this session downloaded the server's answer.
export async function sync(db: DB, device: string) {
  await db.waitForReady()
  const signal = AbortSignal.timeout(20000)
  const { endpoint, token } = await post(device, '/token')
  await db.connect({
    powerSyncEndpoint: endpoint,
    authenticator: { resolveCredentials: async () => token },
    upload: async () => { await upload(db, device) },
    checkpointMode: 'requests', retryDelayMs: 500
  })
  try {
    while ((await db.getUploadQueueStats()).count) {
      signal.throwIfAborted()
      if (db.currentStatus.dataFlowStatus.uploadError) throw db.currentStatus.dataFlowStatus.uploadError
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const checkpoint = await db.requestCheckpoint()
    await checkpoint.waitForSync({ signal })
  } finally {
    await db.disconnect()
  }
}

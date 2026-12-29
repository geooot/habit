// A real wall-clock test. Probe new streams, not just JWT claims or HTTP status.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from './api.ts'
import { post } from './client.ts'

const server = await start()
try {
  const { token, endpoint } = await post('web', '/token')
  server.revoked.add('web')
  const startTime = Date.now()
  await assert.rejects(post('web', '/token'), /401/)
  await assert.rejects(post('web', '/write'), /401/)
  const id = crypto.randomUUID()
  await post('cli', '/write', { schema: 1, expected: null, version: id, id,
    body: JSON.stringify({ kind: 'metric', label: 'After revocation' }) })

  for (const seconds of [1, 85, 92, 152]) {
    await delay(startTime + seconds * 1000 - Date.now())
    const response = await fetch(endpoint + '/sync/stream', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        Accept: 'application/x-ndjson' },
      body: JSON.stringify({ streams: { subscriptions: [] } }), signal: AbortSignal.timeout(6000)
    })
    let data = ''
    try {
      for await (const chunk of response.body!) {
        data += Buffer.from(chunk).toString()
        if (data.includes(id) || data.includes('checkpoint_complete')) break
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'TimeoutError')) throw error
    }
    console.log(seconds, 'seconds, HTTP', response.status, 'downloaded new row', data.includes(id))
    if (seconds === 1) assert(data.includes(id), data)
    if (seconds === 152) assert.equal(response.status, 401)
  }
} finally {
  await server.close()
}

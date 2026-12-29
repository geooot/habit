import assert from 'node:assert/strict'
import { join } from 'node:path'
import { open } from './cli.ts'
import { post, save, state, sync, upload } from './client.ts'

export async function cases(tmp: string, revoked: Set<string>) {
  const manual = open(join(tmp, 'cli.sqlite'))
  const connector = open(join(tmp, 'import.sqlite'))
  const other = open(join(tmp, 'bob.sqlite'))
  const day = '2026-12-25'
  try {
    const metric = await save(manual, { kind: 'metric', label: 'Daily total' })
    await sync(manual, 'cli')
    await sync(connector, 'import')
    const entry = crypto.randomUUID()
    const total = (value: number) => ({
      kind: 'reading' as const, day, metric: metric.id, value, deleted: false,
      origin: { source: 'fake', key: 'total/' + day }
    })
    const readings = async () => (await state(manual)).records.filter(r =>
      r.body.kind === 'reading' && r.body.metric === metric.id).map(r => r.body)

    // Import twice, then correct the original while still offline.
    await save(connector, total(1200), entry)
    await save(connector, total(1200), entry)
    const corrected = await save(connector, total(1850), entry, entry)
    assert.equal((await state(connector)).pending, 2)
    await sync(connector, 'import')
    await sync(manual, 'cli')
    assert.deepEqual(await readings(), [total(1850)])
    const human = await save(manual, total(1900), entry, corrected.version)
    await save(connector, total(1950), entry, corrected.version)
    await sync(manual, 'cli')
    await sync(connector, 'import')
    await sync(manual, 'cli')
    assert.deepEqual(await readings(), [total(1900)])
    const conflict = (await state(manual)).reviews[0]
    assert.equal(conflict.reason, 'stale version')
    assert.deepEqual(JSON.parse(JSON.parse(conflict.attempt).body), total(1950))
    assert.deepEqual((await state(connector)).records, (await state(manual)).records)
    console.log('PASS connector replay, offline correction chain and manual race')

    // A new ID must not create a second daily reading, even for a different source.
    await save(connector, { ...total(1950), origin: { source: 'second', key: day } })
    await sync(connector, 'import')
    await sync(manual, 'cli')
    assert.deepEqual(await readings(), [total(1900)])
    assert((await state(manual)).reviews.some(r => r.reason === 'duplicate window or origin'))
    console.log('PASS competing daily total stays out of credited records')

    await save(connector, { ...total(1900), deleted: true }, entry, human.version)
    await save(manual, total(2000), entry, human.version)
    await sync(connector, 'import')
    await sync(manual, 'cli')
    assert.deepEqual(await readings(), [{ ...total(1900), deleted: true }])
    assert((await state(manual)).reviews.some(r =>
      r.reason === 'stale version' && JSON.parse(JSON.parse(r.attempt).body).value === 2000))
    console.log('PASS delete against edit retains tombstone and proposal')

    // Bypass local validation to simulate an outdated client.
    const bad = crypto.randomUUID()
    await manual.execute('INSERT INTO records(id,version,body,_metadata) VALUES(?,?,?,?)',
      [bad, bad, JSON.stringify({ ...total(10), value: 'ten' }), JSON.stringify({ schema: 1, expected: null })])
    await save(manual, { kind: 'brush', day, deleted: false })
    await sync(manual, 'cli')
    const recovered = await state(manual)
    assert.equal(recovered.pending, 0)
    assert(!recovered.records.some(r => r.id === bad))
    assert(recovered.reviews.some(r => r.reason === 'invalid fields' && JSON.parse(r.attempt).id === bad))
    assert(recovered.records.some(r => r.body.kind === 'brush' && r.body.day === day))
    console.log('PASS invalid entry is reviewable and the next upload completes')

    await sync(other, 'other')
    assert.equal((await state(other)).records.length, 0)
    assert.equal((await state(other)).reviews.length, 0)
    await save(other, { kind: 'brush', day, deleted: false })
    // Try writing over Alice's row using Bob's credentials.
    await save(other, { kind: 'metric', label: 'Collision' }, metric.id)
    await sync(other, 'other')
    const bob = await state(other)
    assert.equal(bob.records.length, 1)
    assert.equal(bob.reviews[0].reason, 'unavailable id')
    await sync(manual, 'cli')
    assert.deepEqual((await state(manual)).records, recovered.records)
    assert.deepEqual((await state(manual)).reviews, recovered.reviews)
    revoked.add('other')
    await save(other, { kind: 'brush', day, deleted: false })
    await assert.rejects(upload(other, 'other'), /401/)
    await assert.rejects(post('other', '/token'), /401/)
    assert.equal((await state(other)).pending, 1)
    console.log('PASS account isolation and revoked write/renewal with pending data retained')
  } finally {
    await Promise.all([manual.close(), connector.close(), other.close()])
  }
}

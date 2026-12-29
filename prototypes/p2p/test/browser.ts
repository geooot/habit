import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, stat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { rendezvous } from '../src/signal.ts'
import { ownerDevice, guestDevice, syncDevice } from './devices.ts'
import { title } from './fixture.ts'
import type {} from '../src/browser.ts'

test('WebRTC peers with optional blind storage', { timeout: 60000 }, async (t) => {
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  await server.listen()
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  async function client(device = ownerDevice) {
    const page = await browser.newPage()
    page.on('pageerror', (error) => console.error(error.message))
    page.setDefaultTimeout(8000)
    await page.goto(server.resolvedUrls!.local[0])
    await page.waitForFunction(() => !!window.setup)
    await page.evaluate(async (local) => {
      window.peer = await window.setup(local)
    }, device)
    return page
  }
  async function room() {
    const r = await rendezvous()
    t.after(r.close)
    return r
  }
  await t.test(
    'a verified invitation, concurrent edits, incremental exchange and undo without a storage service',
    async () => {
      const a = await client(),
        b = await client(guestDevice)
      await a.evaluate(() => window.peer.start())
      const owner = await a.evaluate(() => window.peer.contact)
      const guest = await b.evaluate(() => window.peer.contact)
      async function sync(pair = false) {
        const r = await room()
        const sizes = await Promise.all([
          a.evaluate(({ url, key, remote }) => window.peer.sync(url, true, remote, key), {
            remote: guestDevice,
            url: r.url,
            key: pair ? guest : undefined,
          }),
          b.evaluate(({ url, key, remote }) => window.peer.sync(url, false, remote, key), {
            remote: ownerDevice,
            url: r.url,
            key: pair ? owner : undefined,
          }),
        ])
        assert.deepEqual(r.signals, ['offer', 'answer'])
        await Promise.all([a.evaluate(() => window.peer.close()), b.evaluate(() => window.peer.close())])
        return sizes
      }
      await sync(true)
      const id = await a.evaluate(() => window.peer.log())
      const other = await b.evaluate(() => window.peer.log())
      await sync()
      const state = await a.evaluate(() => window.peer.status())
      assert.deepEqual(state, await b.evaluate(() => window.peer.status()))
      assert.equal(state.score, 1)
      assert.deepEqual(state.ids.toSorted(), [id, other].sort())
      assert.deepEqual(
        (await sync()).map((result) => result.sent),
        [2, 2],
      )
      await b.evaluate((id) => window.peer.undo(id), id)
      await sync()
      assert.deepEqual(await a.evaluate(() => window.peer.status()), {
        score: 0.5,
        ids: [other],
        review: [],
        unreadable: 0,
      })
      await a.close()
      await b.close()
    },
  )
  await t.test(
    'a Node process exits before the phone downloads its encrypted edit from restarted storage',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'habit-peer-'))
      t.after(() => rm(dir, { recursive: true, force: true }))
      const file = join(dir, 'replica.blob')
      const phone = await client()
      await phone.evaluate(() => window.peer.start())
      const owner = await phone.evaluate(() => window.peer.contact)
      const direct = await room(),
        upload = await room()
      const child = fork(new URL('./sender.ts', import.meta.url))
      t.after(() => {
        if (child.exitCode === null) child.kill()
      })
      const exit = once(child, 'exit')
      const [guest] = await once(child, 'message')
      const done = once(child, 'message')
      async function storage(url: string, remote: typeof ownerDevice) {
        const peer = fork(new URL('./storage-peer.ts', import.meta.url))
        t.after(() => {
          if (peer.exitCode === null) peer.kill()
        })
        const stopped = once(peer, 'exit')
        peer.send({ file, url, local: syncDevice, remote })
        assert.equal((await stopped)[0], 0)
      }
      child.send({ direct: direct.url, store: upload.url, owner })
      const write = Promise.all([storage(upload.url, guestDevice), done])
      await phone.evaluate(({ url, guest, remote }) => window.peer.sync(url, true, remote, guest), {
        url: direct.url,
        guest,
        remote: guestDevice,
      })
      await phone.evaluate(() => window.peer.close())
      const [, [{ id }]] = await write
      assert.equal((await exit)[0], 0)
      assert.equal((await phone.evaluate(() => window.peer.status())).score, 0)
      const bytes = await readFile(file)
      assert.deepEqual(await readdir(dir), ['replica.blob'])
      assert.equal((await stat(file)).mode & 0o777, 0o600)
      for (const text of [title, 'Confidential note 921', id]) assert.equal(bytes.includes(text), false)
      const download = await room()
      await Promise.all([
        storage(download.url, ownerDevice),
        phone.evaluate(({ url, remote }) => window.peer.sync(url, true, remote), {
          url: download.url,
          remote: syncDevice,
        }),
      ])
      assert.deepEqual(await phone.evaluate(() => window.peer.status()), {
        score: 0.5,
        ids: [id],
        review: [],
        unreadable: 0,
      })
      await phone.close()
    },
  )
})

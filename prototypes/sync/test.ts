import { cases } from './cases.ts'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { start } from './api.ts'
import { open } from './cli.ts'
import { api, post, state, upload } from './client.ts'

const tmp = await mkdtemp(join(tmpdir(), 'habit-'))
const file = join(tmp, 'cli.sqlite')
const day = '2026-12-23'
type Snapshot = Awaited<ReturnType<typeof state>>
const count = (s: Snapshot, date: string) => s.records.filter(({ body }) =>
  body.kind === 'brush' && body.day === date && !body.deleted).length

async function cli(...args: string[]): Promise<Snapshot> {
  const { stdout } = await promisify(execFile)(process.execPath, ['cli.ts', file, ...args], { timeout: 30000 })
  return JSON.parse(stdout.trim().split('\n').at(-1)!)
}

async function browser(offline: boolean, fn: (page: Page) => Promise<void>) {
  const context = await chromium.launchPersistentContext(join(tmp, 'profile'), {
    executablePath: process.env.CHROME || 'google-chrome', headless: true
  })
  try {
    await context.setOffline(offline)
    const page = context.pages()[0]
    page.setDefaultTimeout(25000)
    page.on('pageerror', e => console.error(e))
    page.on('console', e => {
      if (e.type() === 'error' && !e.text().includes('ERR_INTERNET_DISCONNECTED')) console.error(e.text())
    })
    await page.goto(api)
    await page.getByText('Offline shell ready').waitFor()
    await page.locator('#day').fill(day)
    await fn(page)
  } finally {
    await context.close()
  }
}

async function snapshot(page: Page): Promise<Snapshot> {
  await page.locator('button:enabled').first().waitFor()
  return JSON.parse(await page.locator('pre').innerText())
}
async function click(page: Page, label: string) {
  await page.getByRole('button', { name: label }).click()
  const result = await snapshot(page)
  assert.equal(await page.getByRole('status').innerText(), label === 'Sync' ? 'Checkpoint applied' : 'Saved locally')
  return result
}

const server = await start()
try {
  const key = crypto.randomUUID()
  const saved = await cli('brush', day, key)
  assert.equal(saved.pending, 1)
  assert.deepEqual(await cli('show'), saved)
  assert.deepEqual(await cli('brush', day, key), saved)
  console.log('PASS CLI restart and repeated command')

  if (process.env.CHROME) {
    await browser(false, async () => {})
    await browser(true, async page => {
      await page.locator('#label').fill('Humidity')
      await click(page, 'Create metric')
      await page.locator('#value').fill('42.5')
      await click(page, 'Log value')
      assert.equal((await click(page, 'Brush +1')).pending, 3)
    })
    await browser(true, async page => {
      const s = await snapshot(page)
      assert.equal(s.pending, 3)
      assert(s.records.some(r => r.body.kind === 'reading' && r.body.value === 42.5))
    })
    console.log('PASS offline browser restart, metric, reading and pending queue')

    // Replace the static build while v1 still has unacknowledged changes.
    await browser(false, async page => {
      const dir = join(tmp, 'v2')
      await promisify(execFile)('pnpm', ['exec', 'vite', 'build', '--outDir', dir], {
        env: { ...process.env, VITE_UPGRADE: 'yes' }
      })
      await promisify(execFile)(process.execPath, ['cache.mjs', dir])
      server.serve(dir)
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready
        const changed = new Promise<void>((resolve, reject) => {
          navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true })
          setTimeout(() => reject(Error("Worker activation timed out")), 10000)
        })
        await registration.update()
        await changed
      })
      await page.reload()
      await page.waitForFunction(() => document.title.endsWith('v2'))
    })
    await browser(true, async page => {
      assert.match(await page.title(), /v2$/)
      assert.equal((await snapshot(page)).pending, 3)
      await page.locator('#day').fill('2026-12-22')
      await click(page, 'Brush +1')
      assert.equal((await click(page, 'Undo one brush')).pending, 5)
    })
    console.log('PASS worker update, additive schema migration and offline web correction')
  }

  server.dropReply.add('cli')
  const disconnected = open(file)
  try {
    await assert.rejects(upload(disconnected, 'cli'), /fetch failed/)
  } finally { await disconnected.close() }
  assert.equal((await cli('show')).pending, 1)
  const first = await cli('sync')
  assert.equal(first.pending, 0)
  assert.equal(count(first, day), 1)
  await assert.rejects(post('cli', '/write', { id: key, version: key, schema: 1, expected: null,
    body: JSON.stringify({ kind: 'brush', day, deleted: true }) }), /409/)
  console.log('PASS lost HTTP acknowledgement, replay and changed payload rejection')

  if (process.env.CHROME) {
    const next = '2026-12-24'
    await browser(false, async page => {
      assert.equal(count(await click(page, 'Sync'), day), 2)
      const downloaded = await cli('sync')
      assert.equal(count(downloaded, day), 2)
      assert(downloaded.records.some(r => r.body.kind === 'brush' && r.body.deleted))
      assert(downloaded.records.some(r => r.body.kind === 'reading' && r.body.value === 42.5))
      await page.context().setOffline(true)
      await page.locator('#day').fill(next)
      await click(page, 'Brush +1')
      await cli('brush', next)
      await page.context().setOffline(false)
      assert.equal(count(await click(page, 'Sync'), next), 1)
      const second = await cli('sync')
      assert.equal(count(second, next), 2)
      assert.deepEqual((await click(page, 'Sync')).records, second.records)
    })
    console.log('PASS web and Node converge in both orders')
  } else console.log('SKIP browser (set CHROME to an executable path)')
  await cases(tmp, server.revoked)
} finally {
  await server.close()
  await rm(tmp, { recursive: true, force: true })
}

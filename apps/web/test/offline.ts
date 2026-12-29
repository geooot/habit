import { createCountGoal, createSnapshot, dayView, logCheck } from '@habit/client'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, type Page } from 'playwright-core'
import { preview } from 'vite'

test(
  'daily and weekly goals survive closing Chrome and reopening without a server',
  { timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'habit-browser-'))
    t.after(() => rm(dir, { force: true, recursive: true }))
    const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
    const url = server.resolvedUrls!.local[0]
    t.after(() => server.close())
    const errors: string[] = []
    async function open(offline: boolean) {
      const context = await chromium.launchPersistentContext(dir, {
        executablePath: process.env.CHROME,
        channel: process.env.CHROME ? undefined : 'chrome',
        headless: true,
        offline,
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        timezoneId: 'America/Los_Angeles',
      })
      t.after(() => context.close())
      const page = context.pages()[0]
      page.setDefaultTimeout(4500)
      page.on('pageerror', (error) => errors.push(error.message))
      await page.clock.setFixedTime(new Date('2027-01-06T23:30:00-08:00'))
      await page.goto(url)
      return page
    }
    function button(page: Page, name: string) {
      return page.getByRole('button', { name, exact: true })
    }
    const page = await open(false)
    await button(page, 'Create goal').click()
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.getByLabel('Goal name').fill('Brush teeth')
    await page.getByLabel('Target').fill('2')
    await button(page, 'Choose icon').click()
    await button(page, '🪥').click()
    await button(page, 'Create goal').click()
    await button(page, 'Add one to Brush teeth').waitFor()
    const stale = await page.context().newPage()
    await stale.clock.setFixedTime(new Date('2027-01-06T23:30:00-08:00'))
    await stale.goto(url)
    await button(stale, 'Add one to Brush teeth').waitFor()
    await page.context().setOffline(true)
    await button(page, 'Add one to Brush teeth').click()
    await page.getByText('1 of 2', { exact: true }).waitFor()
    await button(stale, 'Add one to Brush teeth').click()
    await stale
      .getByRole('alert')
      .filter({ hasText: /changed in another window/ })
      .waitFor({ timeout: 4500 })
    await stale.close()
    await button(page, 'Brush teeth').click()
    await page
      .getByRole('group', { name: /Difficulty/ })
      .getByText('3')
      .click()
    await page.getByLabel(/Notes/).fill('After dinner')
    await button(page, 'Save check-in').click()
    await page.getByText('2 of 2 · Done').waitFor()
    await button(page, 'Undo').click()
    await page.getByText('1 of 2', { exact: true }).waitFor()
    await button(page, 'Goals').click()
    await button(page, 'Create goal').click()
    await page.getByLabel('Goal name').fill('Walk')
    await page.getByLabel('Repeat').selectOption('week')
    await button(page, 'Create goal').click()
    await button(page, 'Add one to Walk').click()
    await page.getByText('1 of 1 · Done').waitFor()
    await page.context().close()
    await server.close()

    const reopened = await open(true)
    await reopened.getByText('1 of 2', { exact: true }).waitFor()
    await reopened.getByText('1 of 1 · Done').waitFor()
    await reopened.getByText(/6 local changes/).waitFor()
    await reopened.getByRole('button', { name: /January 6, 2027, 50% complete/ }).waitFor()
    await reopened.clock.setFixedTime(new Date('2027-01-07T00:05:00-08:00'))
    await reopened.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await reopened.getByText('0 of 2', { exact: true }).waitFor()
    await reopened.getByText('1 of 1 · Done').waitFor()
    await reopened.getByRole('button', { name: /January 6, 2027, 50% complete/ }).click()
    await reopened.getByText('1 of 2', { exact: true }).waitFor()
    await button(reopened, 'Go to today').click()
    await reopened.getByText('0 of 2', { exact: true }).waitFor()
    await button(reopened, 'Show month').click()
    await button(reopened, 'Close month').click()
    assert.deepEqual(errors, [])
  },
)

test(
  'upgrades a plaintext journal atomically and refuses to reset unreadable data',
  { timeout: 30000 },
  async (t) => {
    const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
    t.after(() => server.close())
    const url = server.resolvedUrls!.local[0]
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date('2027-01-06T15:40:00Z'))
    await page.goto(url + 'manifest.webmanifest')
    const date = '2027-01-06'
    const profile = { accountId: 'migration-test', timeZone: 'UTC' }
    const goal = createCountGoal(createSnapshot(profile.accountId, profile.timeZone), {
      title: 'Private goal',
      emoji: '🎯',
      target: 2,
      start: date,
      weekly: false,
    })
    const log = logCheck(goal, dayView(goal, date).daily[0], date, { note: 'Private note' })
    await page.evaluate(
      async ({ profile, ops }) => {
        const open = indexedDB.open('habit-local-preview', 1)
        open.onupgradeneeded = () => {
          open.result.createObjectStore('profile')
          open.result.createObjectStore('journal')
        }
        await new Promise<void>((resolve, reject) => {
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction(['profile', 'journal'], 'readwrite')
            tx.objectStore('profile').put(profile, 'home')
            ops.forEach((op, i) => tx.objectStore('journal').put(op, i + 1))
            tx.oncomplete = () => {
              open.result.close()
              resolve()
            }
            tx.onabort = () => reject(tx.error)
          }
        })
      },
      { profile, ops: [goal.lastOperation, log.lastOperation] },
    )
    await page.goto(url)
    await page.getByText('1 of 2', { exact: true }).waitFor()
    await page.reload()
    await page.getByRole('button', { name: 'Private goal', exact: true }).click()
    await page.getByText('Private note', { exact: true }).waitFor()
    const inspected = await page.evaluate(async () => {
      const open = indexedDB.open('habit-local-preview')
      return new Promise((resolve, reject) => {
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction(['profile', 'journal', 'keys'], 'readwrite')
          const home = tx.objectStore('profile').get('home')
          const key = tx.objectStore('keys').get('local')
          const journal = tx.objectStore('journal')
          const records = journal.getAll()
          // Simulate a broken storage restore without altering any saved records.
          tx.objectStore('keys').delete('local')
          tx.oncomplete = () => {
            const all = [home.result, ...records.result]
            db.close()
            resolve({
              extractable: key.result.extractable,
              encrypted: all.every(
                (r) =>
                  Object.keys(r).sort().join(',') === 'ciphertext,format,iv' &&
                  r.ciphertext instanceof ArrayBuffer &&
                  r.iv.length === 12,
              ),
              count: records.result.length,
              distinct: new Set(all.map((r) => r.iv.join(','))).size,
            })
          }
          tx.onabort = () => reject(tx.error)
        }
      })
    })
    assert.deepEqual(inspected, { extractable: false, encrypted: true, count: 2, distinct: 3 })
    await page.reload()
    await page.getByText(/Could not open your local records/).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Create goal' }).count(), 0)
  },
)

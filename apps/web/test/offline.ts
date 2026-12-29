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

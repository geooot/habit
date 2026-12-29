import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, type Page } from 'playwright-core'
import { preview } from 'vite'

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

async function addMetric(
  page: Page,
  name: string,
  type: string,
  options: { unit?: string; counts?: boolean; rows?: boolean } = {},
) {
  await button(page, 'Add metric').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Metric name').fill(name)
  await dialog.getByLabel('Type').selectOption(type)
  if (options.unit) await dialog.getByLabel('Unit').fill(options.unit)
  if (type === 'choice') await dialog.getByLabel('Options').fill('Low, High')
  if (options.counts) await dialog.getByLabel('Use for progress').check()
  if (options.rows) await dialog.getByLabel('Repeat in rows').check()
  await dialog.getByRole('button', { name: 'Add metric', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

test(
  'metric check-ins, corrections, dated edits and independent repeated rows',
  { timeout: 60000 },
  async (t) => {
    const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
    t.after(() => server.close())
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
      timezoneId: 'UTC',
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.clock.setFixedTime(new Date('2027-01-06T18:00:00Z'))
    await page.goto(server.resolvedUrls!.local[0])
    const click = (name: string) => button(page, name).click()
    const text = (value: string) => page.getByText(value, { exact: true }).waitFor()
    await click('Start fresh')
    await click('Skip and set up manually')
    await click('Create goal')
    await page.getByLabel('Goal name').fill('Read')
    await page.getByLabel('Repeat').selectOption('week')
    await addMetric(page, 'Pages', 'number', { unit: 'pages', counts: true })
    await addMetric(page, 'Book', 'text')
    await addMetric(page, 'Focus', 'choice')
    await page.getByLabel('Target').fill('100')
    await click('Create goal')
    const pages = page.getByRole('spinbutton', { name: /Pages/ })
    for (const amount of [35, 40]) {
      await click('Log Read')
      await pages.fill(String(amount))
      await page.getByLabel('Book').fill('A novel')
      if (amount === 35) await page.getByLabel('Focus').selectOption({ label: 'High' })
      await click('Save check-in')
      await text((amount === 35 ? '35' : '75') + ' of 100 pages')
    }
    await click('Progress')
    await page.getByLabel('Metric').selectOption({ label: 'Focus' })
    await page.getByRole('button', { name: /High/ }).waitFor()
    await page.getByLabel('Metric').selectOption({ label: 'Pages (pages)' })
    await text('75')
    await click('Readings')
    assert.equal(await page.locator('.reading').count(), 2)
    await click('Daily totals')
    await page.getByRole('button', { name: /40 pages/ }).click()
    await pages.fill('65')
    await click('Save changes')
    await text('100')
    await click('Goals')
    await click('Edit Read')
    assert.equal(await page.getByLabel('Effective from').inputValue(), '2027-01-11')
    await addMetric(page, 'Minutes', 'number', { unit: 'min', counts: true })
    await page.getByLabel('Target').fill('60')
    await click('Save changes')
    await text('Changes scheduled')
    await page.reload()
    await button(page, 'Edit Read').waitFor()
    await click('Day')
    await text('100 of 100 pages · Done')
    await click('Show month')
    await page.getByRole('button', { name: /January 11, 2027, Upcoming/ }).click()
    await text('0 of 60 min')
    assert.equal(await button(page, 'Log Read').count(), 0)
    await click('Go to today')
    await click('Goals')
    await click('Create goal')
    await page.getByLabel('Goal name').fill('Workout')
    await page.getByLabel('Repeat').selectOption('week')
    await page.getByLabel('Target').fill('2')
    await addMetric(page, 'Reps', 'number', { rows: true })
    await addMetric(page, 'Load', 'number', { unit: 'kg', rows: true })
    await page.getByText('Track items independently').click()
    await page.getByLabel('Items, one per line').fill('Squat\nRow')
    await click('Create goal')
    await click('Log Workout · Squat')
    await page.getByLabel('Reps').fill('8')
    await page.getByLabel('Load').fill('75')
    await click('Copy last row')
    assert.equal(await page.getByLabel('Load').nth(1).inputValue(), '75')
    await click('Save check-in')
    await text('1 of 2')
    await text('0 of 2')
    await click('Workout · Squat')
    await text('Row 2 · Reps 8 · Load 75 kg')
    await click('Day')
    await click('Goals')
    await click('Create goal')
    await page.getByLabel('Goal name').fill('Weigh in')
    await addMetric(page, 'Weight', 'number', { unit: 'kg', counts: true })
    await page.getByLabel('Comparison').selectOption('record')
    assert.equal(await page.getByLabel('Target').count(), 0)
    await click('Create goal')
    await click('Log Weigh in')
    await page.getByRole('spinbutton', { name: /Weight/ }).fill('70.5')
    await click('Save check-in')
    await text('Recorded · Done')
    await click('Weigh in')
    assert.equal(await page.getByRole('spinbutton', { name: /Weight/ }).inputValue(), '70.5')
    assert.deepEqual(errors, [])
  },
)

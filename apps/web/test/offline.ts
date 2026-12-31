import {
  admit,
  enrollment,
  initialize,
  createCountGoal,
  createSnapshot,
  dayView,
  logCheck,
} from '@habit/client'
import assert from 'node:assert/strict'
import { cp, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chromium, type Page, type WebSocketRoute } from 'playwright-core'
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
    function painting(page: Page) {
      return page.locator('.scene img').evaluate(async (img: HTMLImageElement) => {
        await img.decode()
        return img.src
      })
    }
    const first = await open(false)
    await button(first, 'Start fresh').click()
    await button(first, 'Skip and set up manually').click()
    await button(first, 'Dismiss tip').waitFor()
    const firstPainting = await painting(first)
    await first.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await first.context().close()
    const page = await open(true)
    await button(page, 'Dismiss tip').waitFor()
    for (const tab of ['Goals', 'Progress', 'Settings']) {
      await button(page, tab).click()
      assert.equal(page.url(), url + tab.toLowerCase())
      await page.reload()
      await page.locator('nav [aria-current="page"]').filter({ hasText: tab }).waitFor()
    }
    await page.goBack()
    await page.locator('nav [aria-current="page"]').filter({ hasText: 'Progress' }).waitFor()
    await page.goForward()
    await page.locator('nav [aria-current="page"]').filter({ hasText: 'Settings' }).waitFor()
    await page.goto(url + 'goals#edit=missing')
    await button(page, 'Create goal').waitFor()
    assert.equal(page.url(), url + 'goals')
    await button(page, 'Day').click()
    await button(page, 'Create goal').click()
    assert.equal(page.url(), url + '#new=goal')
    await page.goBack()
    await button(page, 'Dismiss tip').waitFor()
    await page.goForward()
    await page.getByLabel('Goal name').fill('Brush teeth')
    page.once('dialog', (dialog) => dialog.dismiss())
    await page.goBack()
    await page.waitForURL(url + '#new=goal')
    assert.equal(await page.getByLabel('Goal name').inputValue(), 'Brush teeth')
    await page.getByLabel('Target').fill('2')
    await button(page, 'Choose icon').click()
    const sheet = page.locator('dialog[open] .panel')
    assert.equal(await sheet.evaluate((el) => getComputedStyle(el).animationName), 'sheet-in')
    assert.equal(await sheet.evaluate((el) => getComputedStyle(el).borderTopWidth), '1px')
    await page.waitForFunction(
      () => document.querySelector('.focused')!.getBoundingClientRect().width < innerWidth * 0.96,
    )
    await button(page, '🪥').click()
    await button(page, 'Create goal').click()
    await button(page, 'Add one to Brush teeth').waitFor()
    const stale = await page.context().newPage()
    await stale.clock.setFixedTime(new Date('2027-01-06T23:30:00-08:00'))
    await stale.goto(url)
    await button(stale, 'Add one to Brush teeth').waitFor()
    assert.equal(await button(stale, 'Dismiss tip').count(), 0)
    await page.context().setOffline(true)
    await page.evaluate(() => {
      document.addEventListener('animationstart', (event) => {
        if (event.animationName === 'settle-row')
          document.body.dataset.settlements = String(Number(document.body.dataset.settlements ?? 0) + 1)
      })
    })
    await button(page, 'Add one to Brush teeth').click()
    await page.getByText('1 of 2', { exact: true }).waitFor()
    assert.equal(await page.locator('.just-settled').count(), 0)
    const toast = page.locator('.toast')
    await toast.getByText('Brush teeth logged').waitFor()
    await toast.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
    })
    const pill = await toast.boundingBox()
    const nav = await page.getByRole('navigation').boundingBox()
    assert.ok(pill && nav && pill.width < nav.width && pill.height === 44 && pill.y + pill.height < nav.y)
    assert.equal(await toast.evaluate((el) => getComputedStyle(el).animationName), 'toast-in')
    await toast.getByText('Brush teeth logged').tap()
    await toast.waitFor({ state: 'hidden' })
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
    await page.locator('body[data-settlements="1"]').waitFor({ state: 'attached' })
    assert.equal(
      await page.locator('.settled .circle').evaluate((el) => getComputedStyle(el).animationName),
      'settle-badge',
    )
    await button(page, 'Undo').tap()
    await page.getByText('1 of 2', { exact: true }).waitFor()
    await button(page, 'Goals').click()
    await button(page, 'Create goal').click()
    await page.getByLabel('Goal name').fill('Walk')
    await page.getByLabel('Repeat').selectOption('week')
    await button(page, 'Create goal').click()
    await button(page, 'Add one to Walk').click()
    await page.getByText('1 of 1 · Done').waitFor()
    await page.locator('body[data-settlements="2"]').waitFor({ state: 'attached' })
    // A swipe starting on Undo must not fire the button's synthetic click.
    const undo = button(page, 'Undo')
    await undo.hover()
    const box = await undo.boundingBox()
    assert.ok(box)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 95, y, { steps: 6 })
    await page.mouse.up()
    await toast.waitFor({ state: 'hidden' })
    await page.getByText('1 of 1 · Done').waitFor()
    await button(page, 'Goals').click()
    await button(page, 'Day').click()
    await page.getByText('1 of 1 · Done').waitFor()
    assert.equal(await page.locator('.just-settled').count(), 0)
    await page.context().close()
    await server.close()

    const reopened = await open(true)
    await reopened.getByText('1 of 2', { exact: true }).waitFor()
    await reopened.getByText('1 of 1 · Done').waitFor()
    await reopened.getByText(/6 local changes/).waitFor()
    assert.equal(await painting(reopened), firstPainting)
    await reopened.getByRole('button', { name: /January 6, 2027, 50% complete/ }).waitFor()
    await reopened.clock.setFixedTime(new Date('2027-01-07T00:05:00-08:00'))
    await reopened.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await reopened.getByText('0 of 2', { exact: true }).waitFor()
    const nextPainting = await painting(reopened)
    assert.notEqual(nextPainting, firstPainting)
    await reopened.getByText('1 of 1 · Done').waitFor()
    await reopened.getByRole('button', { name: /January 6, 2027, 50% complete/ }).click()
    await reopened.getByText('1 of 2', { exact: true }).waitFor()
    assert.equal(await painting(reopened), nextPainting)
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
          const tx = db.transaction(['profile', 'updates', 'keys'], 'readwrite')
          const home = tx.objectStore('profile').get('home')
          const key = tx.objectStore('keys').get('local')
          const journal = tx.objectStore('updates')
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
    assert.deepEqual(inspected, { extractable: false, encrypted: true, count: 1, distinct: 2 })
    await page.reload()
    await page.getByText(/Could not open your local records/).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Create goal' }).count(), 0)
  },
)

test('first-run choices, offline dismissal and responsive layouts', { timeout: 45000 }, async (t) => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
  t.after(() => server.close())
  const url = server.resolvedUrls!.local[0]
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(4500)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  await page.getByRole('heading', { name: 'Welcome to Habit' }).waitFor()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.context().setOffline(true)
  await page.reload()
  await click('Start fresh')
  await click('Back')
  await click('Start fresh')
  await click('Skip and set up manually')
  const tip = page.getByRole('button', { name: 'Dismiss tip' })
  await tip.waitFor()
  await page.reload()
  await tip.waitFor()
  async function resize(width: number, height: number) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction(
      ({ width, height }) => document.documentElement.clientHeight === height && innerWidth === width,
      { width, height },
    )
    assert.deepEqual(
      await page
        .locator('main, .panes, .panel, nav')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map((n) => n.className),
        ),
      [],
      width + 'x' + height,
    )
  }
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [540, 720],
    [568, 320],
    [667, 375],
    [768, 1024],
    [844, 390],
    [1024, 768],
    [1366, 912],
  ]) {
    await resize(width, height)
    const aligned = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
      const tip = box('.goal-tip'),
        create = box('.welcome .primary'),
        nav = box('nav')
      return (
        tip.top > create.bottom &&
        tip.bottom < nav.top &&
        create.top >= 0 &&
        Math.abs(tip.left + tip.width / 2 - create.left - create.width / 2) < 1 &&
        nav.bottom <= innerHeight &&
        nav.width <= 480 &&
        (innerWidth < 700 || box('.mast').right < create.left)
      )
    })
    assert.ok(aligned, width + 'x' + height)
  }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 740,
    height: 720,
    screenWidth: 740,
    screenHeight: 720,
    mobile: true,
    deviceScaleFactor: 1,
    displayFeature: { orientation: 'vertical', offset: 350, maskLength: 40 },
  })
  await page.waitForFunction(() => matchMedia('(horizontal-viewport-segments: 2)').matches)
  assert.ok(
    await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
      return (
        box('.mast').right <= 350 &&
        box('.goal-tip').left >= 390 &&
        box('nav').left >= 390 &&
        box('nav').right <= 740
      )
    }),
  )
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await resize(568, 320)
  await click('Show month')
  await page.locator('.track[data-month] .week:last-child .day').nth(3).click()
  await page.getByRole('button', { name: 'Show month' }).waitFor()
  await click('Dismiss tip')
  await tip.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByRole('navigation').waitFor()
  assert.equal(await tip.count(), 0)
  await click('Show month')
  await page.locator('.track[data-month]').waitFor()
  await click('Close month')
  await click('Create goal')
  await resize(320, 568)
  assert.ok(
    await page.locator('input[type="date"]').evaluate((input) => {
      const field = input.getBoundingClientRect()
      const label = input.parentElement!.getBoundingClientRect()
      return field.left >= label.left && field.right <= label.right && field.right <= innerWidth
    }),
  )
  await resize(844, 390)
  await click('Choose icon')
  assert.equal(
    await page.locator('dialog[open] .panel').evaluate((el) => getComputedStyle(el).animationName),
    'none',
  )
  assert.equal(await page.locator('.focused').evaluate((el) => getComputedStyle(el).transform), 'none')
  await click('📚')
  await page.getByLabel('Goal name').fill('Read')
  await resize(768, 1024)
  await page.locator('main .goal-preview').scrollIntoViewIfNeeded()
  const save = await page.locator('footer button').boundingBox()
  assert.ok(save && save.y + save.height <= 1024 && save.y > 900)
  await click('Create goal')
  await click('Add one to Read')
  assert.equal(await page.locator('.settled').evaluate((el) => getComputedStyle(el).animationName), 'none')
  const toast = page.locator('.toast')
  assert.equal(await toast.evaluate((el) => getComputedStyle(el).animationName), 'none')
  await page.getByRole('button', { name: 'Show month' }).tap()
  await toast.waitFor({ state: 'hidden' })
  await click('Close month')
  await click('Read')
  await resize(1024, 768)
  await page.getByRole('heading', { name: 'Check-ins' }).waitFor()
  await click('Day')
  for (const tab of ['Progress', 'Goals', 'Settings']) {
    await click(tab)
    await resize(820, 1180)
    await resize(375, 650)
    await resize(1180, 820)
  }
  assert.deepEqual(errors, [])
  // The static preview has no signaling relay. Never offer a prompt with a missing code.
  const agent = await browser.newPage()
  agent.setDefaultTimeout(4500)
  await agent.goto(url)
  await agent.context().setOffline(true)
  await agent.getByRole('button', { name: 'Start fresh' }).click()
  await agent.getByText(/Connection ended or expired/).waitFor()
  await agent.getByRole('button', { name: 'Get pairing code' }).waitFor()
  assert.equal(await agent.getByLabel('Setup prompt').count(), 0)
  await agent.getByRole('button', { name: 'Skip and set up manually' }).click()
  await agent.getByRole('navigation').waitFor()

  await agent.setViewportSize({ width: 390, height: 844 })
  await agent.emulateMedia({ reducedMotion: 'reduce' })
  const clickAgent = (name: string) => agent.getByRole('button', { name, exact: true }).click()
  await clickAgent('Settings')
  await clickAgent('Pair a device')
  const sheet = agent.getByRole('dialog')
  const code = sheet.getByLabel('Device code')
  await code.fill('incomplete')
  const field = await code.boundingBox()
  await clickAgent('Review device')
  await sheet.getByRole('alert').waitFor()
  assert.equal(await code.inputValue(), 'incomplete')
  assert.deepEqual(await code.boundingBox(), field)
  await clickAgent('Close')

  await agent.context().setOffline(false)
  const socket = Promise.withResolvers<WebSocketRoute>()
  await agent.routeWebSocket('**/signal/agent', (ws) => socket.resolve(ws))
  await clickAgent('Agent access')
  const action = sheet.locator('.primary')
  const start = await action.boundingBox()
  assert.equal(await sheet.getByText('Get pairing code').count(), 0)
  assert.ok(await action.isDisabled())
  await sheet.getByText('Connecting…').waitFor()
  assert.deepEqual(await action.boundingBox(), start)
  const cancel = sheet.getByRole('button', { name: 'Cancel' })
  const pending = await cancel.boundingBox()
  const ws = await socket.promise
  ws.send(JSON.stringify({ type: 'code', code: 'a'.repeat(32), secret: 'b'.repeat(43) }))
  await sheet.getByLabel('Setup prompt').waitFor()
  assert.deepEqual(await action.boundingBox(), start)
  assert.deepEqual(await cancel.boundingBox(), pending)
  await ws.close({ code: 4000 })
  await sheet.getByText(/Connection ended or expired/).waitFor()
  assert.deepEqual(await action.boundingBox(), start)
})

test('phone calendar follows document scroll without resizing the week grid', async (t) => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 402, height: 874 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'no-preference',
  })
  page.setDefaultTimeout(4500)
  await page.clock.setFixedTime(new Date('2026-12-09T12:00:00Z'))
  await page.goto(server.resolvedUrls!.local[0])
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Start fresh')
  await click('Skip and set up manually')
  await page.locator('.scroll-calendar').waitFor()
  // Stop midway through a gesture without the browser snapping to a week.
  const style = await page.addStyleTag({ content: 'html { scroll-snap-type: none !important }' })
  const samples = await page.evaluate(async () => {
    const track = document.querySelector<HTMLElement>('.track')!
    const box = (selector: string) => track.querySelector(selector)!.getBoundingClientRect()
    const frame = () => new Promise(requestAnimationFrame)
    const samples = []
    for (const y of [192, 96, 0, 96, 192]) {
      window.scrollTo(0, y)
      await frame()
      await frame()
      samples.push({
        mast: box('.mast').top,
        grid: box('.window').height,
        selected: box('.day.chosen').top - box('.labels').bottom,
        rows: track.querySelectorAll('.week:not([inert])').length,
        grip: box('.grip').top - box('.labels').bottom,
        inlineProgress: track.style.getPropertyValue('--progress'),
      })
    }
    return samples
  })
  assert.deepEqual(
    samples.map((s) => s.selected),
    [0, 24, 48, 24, 0],
  )
  assert.deepEqual(
    samples.map((s) => s.grip),
    [48, 144, 240, 144, 48],
  )
  assert.deepEqual(
    samples.map((s) => s.rows),
    [1, 2, 5, 2, 1],
  )
  assert.ok(samples.every((s) => s.mast === 0 && s.grid === 240 && !s.inlineProgress))
  await style.evaluate((el) => {
    el.parentNode?.removeChild(el)
  })
  await click('Show month')
  await page.locator('.track[data-month]').waitFor()
  await page.getByRole('button', { name: /December 30, 2026,/ }).click()
  await page.waitForFunction(() => window.scrollY === 192)
  await page.locator('.week:not([inert]) .chosen').waitFor()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator('.track:not(.scroll-calendar)').waitFor()
  assert.equal(await page.locator('.window').evaluate((el) => el.clientHeight), 48)
})

test('the calendar reaches the top edge while controls clear the status bar', async (t) => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(4500)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const top = (selector: string) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().top)
  const theme = () => page.locator('meta[name="theme-color"][media*="dark"]').getAttribute('content')
  await page.goto(server.resolvedUrls!.local[0])
  await click('Start fresh')
  assert.equal(await theme(), '#302447')
  await click('Skip and set up manually')
  await page.getByRole('navigation').waitFor()
  assert.equal(await top('.mast'), 0)
  assert.equal(await top('.scene'), 0)
  assert.equal(await top('.scene img'), 0)
  assert.equal(
    await page.locator('nav').evaluate((el) => innerHeight - el.getBoundingClientRect().bottom),
    34,
  )
  assert.ok(await page.evaluate(() => window.scrollY > 0 && document.querySelector('main')!.scrollTop === 0))
  assert.equal(await top('.hero h1'), 59 + 23)
  assert.equal(await theme(), '#111115')
  await click('Show month')
  await page.locator('.track[data-month]').waitFor()
  assert.equal(await top('.mast'), 0)
  assert.ok((await top('.mast h2')) >= 59)
  await click('Goals')
  assert.equal(await top('main > .head'), 0)
  assert.equal(await top('.head h1'), 59 + 22)
  assert.equal(await theme(), '#050507')
  await click('Day')
  const week = await page.evaluate(() => window.scrollY)
  await click('Create goal')
  assert.equal(await top('.form .back'), 59 + 8)
  assert.equal(await theme(), '#050507')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  assert.ok(
    await page.evaluate(() => window.scrollY > 0 && document.querySelector('.focused main')!.scrollTop === 0),
  )
  assert.equal(await page.locator('footer').evaluate((el) => el.getBoundingClientRect().bottom), 844)
  await page.goBack()
  await page.waitForFunction((y) => window.scrollY === y, week)
  await click('Settings')
  assert.equal(await page.evaluate(() => window.scrollY), 0)
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  assert.ok(await page.evaluate(() => window.scrollY > 0))
  assert.equal(
    await page.locator('nav').evaluate((el) => innerHeight - el.getBoundingClientRect().bottom),
    34,
  )
})

test('home screen setup is optional, uses each browser prompt once and hides in standalone mode', async (t) => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  page.setDefaultTimeout(4500)
  const install = page.getByRole('button', { name: 'Add to Home Screen' })
  await page.goto(server.resolvedUrls!.local[0])
  await install.waitFor()
  await page.evaluate(() => {
    const viewport = visualViewport!
    Object.defineProperty(viewport, 'offsetTop', { value: 48, configurable: true })
    Object.defineProperty(viewport, 'height', { value: 796, configurable: true })
    viewport.dispatchEvent(new Event('scroll'))
  })
  assert.equal((await page.locator('#habit').boundingBox())?.y, 0)
  assert.equal((await page.locator('#habit').boundingBox())?.height, 844)
  await page.evaluate(() => {
    Reflect.deleteProperty(visualViewport!, 'offsetTop')
    Reflect.deleteProperty(visualViewport!, 'height')
    visualViewport!.dispatchEvent(new Event('resize'))
  })
  async function checkPinned(width: number, height: number) {
    await page.setViewportSize({ width, height })
    await page.waitForFunction((h) => document.documentElement.clientHeight === h, height)
    const placement = await page.evaluate(() => {
      const actions = document.querySelector('.intro-actions')!
      const scroller = document.querySelector(innerWidth >= 700 ? '.intro-content' : '.intro-body')!
      const buttons = Array.from(actions.querySelectorAll('button')).filter((b) => b.offsetHeight)
      const before = buttons[0].getBoundingClientRect().top
      window.scrollTo(0, document.documentElement.scrollHeight)
      const first = buttons[0].getBoundingClientRect()
      const last = buttons.at(-1)!.getBoundingClientRect()
      return {
        // Scroll offsets round to pixels even when line boxes have fractional heights.
        fixed: Math.abs(before - first.top) < 0.5,
        visible: first.top >= scroller.getBoundingClientRect().bottom && last.bottom <= innerHeight,
        bottom: Math.round(innerHeight - last.bottom),
        pane: innerWidth < 700 || first.left > innerWidth / 2,
      }
    })
    assert.deepEqual(placement, { fixed: true, visible: true, bottom: 24, pane: true }, width + 'x' + height)
  }
  for (const [w, h] of [
    [390, 844],
    [320, 568],
    [568, 320],
    [768, 1024],
    [1024, 768],
  ])
    await checkPinned(w, h)
  // Headless Chrome does not expose the operating system install dialog.
  async function offer(outcome: 'dismissed' | 'accepted') {
    await page.evaluate((outcome) => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: async () => {
          document.body.dataset.choice = outcome
        },
        userChoice: Promise.resolve({ outcome }),
      })
      window.dispatchEvent(event)
    }, outcome)
  }
  await offer('dismissed')
  await install.click()
  assert.equal(await page.locator('body').getAttribute('data-choice'), 'dismissed')
  await install.click()
  const guide = page.getByRole('dialog')
  await guide.getByText('iPhone or iPad').waitFor()
  await guide.locator('.panel').evaluate(async (panel) => {
    await Promise.all(panel.getAnimations().map((animation) => animation.finished))
  })
  await page.setViewportSize({ width: 568, height: 320 })
  await page.waitForFunction(() => document.querySelector('dialog[open]')?.clientHeight === 320)
  await guide.locator('.install-steps').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  const done = await guide.getByRole('button', { name: 'Done' }).boundingBox()
  assert.ok(done && done.y + done.height === 308, JSON.stringify(done))
  await guide.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'Start fresh' }).click()
  assert.equal(await page.locator('.intro header img').count(), 0)
  await checkPinned(568, 320)
  await checkPinned(1024, 768)
  await page.getByRole('button', { name: 'Back' }).click()
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Start fresh')
  await click('Skip and set up manually')
  await offer('dismissed')
  await click('Settings')
  const appHeading = page.getByRole('heading', { name: 'App', exact: true })
  await appHeading.waitFor()
  assert.equal(await page.locator('.settings-layout section h2').first().innerText(), 'App')
  await install.click()
  assert.equal(await guide.count(), 0)
  await install.click()
  const transfer = guide.getByText(/Import backup file/)
  assert.equal(await transfer.isVisible(), false)
  await guide.getByText('Did Habit open without your data?').click()
  await guide.getByText(/Return to Habit in Safari/).waitFor()
  await transfer.waitFor()
  await guide.getByRole('button', { name: 'Done' }).click()
  await offer('accepted')
  await install.click()
  await install.waitFor({ state: 'hidden' })
  assert.equal(await appHeading.count(), 0)
  assert.equal(await page.locator('body').getAttribute('data-choice'), 'accepted')
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.reload()
  await page.getByRole('heading', { name: 'Settings' }).waitFor()
  assert.equal(await install.count(), 0)
  assert.equal(await appHeading.count(), 0)
})

test('sheets scale the visible background evenly below the status bar', async (t) => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'no-preference',
  })
  page.setDefaultTimeout(4500)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.goto(server.resolvedUrls!.local[0])
  async function checkSheet(name: string) {
    const scroll = await page.evaluate(() => window.scrollY)
    await click(name)
    await page.locator('dialog[open]').waitFor()
    const background = await page.locator('main').evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
      const style = getComputedStyle(el)
      const scale = new DOMMatrix(style.transform)
      return {
        x: scale.a,
        y: scale.d,
        top: el.getBoundingClientRect().top + window.scrollY * scale.d,
        clip: style.clipPath,
      }
    })
    assert.equal(background.x, background.y)
    assert.ok(background.x < 1)
    assert.ok(Math.abs(background.top - 59) < 1)
    assert.match(background.clip, /round 28px/)
    await click('Close')
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => getComputedStyle(document.querySelector('main')!).transform === 'none')
    assert.equal(await page.evaluate(() => window.scrollY), scroll)
  }
  await checkSheet('Sync or restore')
  await click('Start fresh')
  await click('Skip and set up manually')
  await click('Settings')
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  assert.ok(await page.evaluate(() => window.scrollY > 0))
  await checkSheet('Import backup file')
  await click('Storage peers')
  const sheet = page.locator('dialog[open] > .storage-setup')
  await sheet.evaluate(async (panel) => {
    await Promise.all(panel.getAnimations().map((animation) => animation.finished))
  })
  const picker = sheet.getByLabel('Installation')
  await picker.selectOption('nixos')
  await picker.focus()
  // A native picker can leave the visual viewport shorter by a toolbar
  // even though the layout viewport still extends behind the home indicator.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport!, 'height', { value: innerHeight - 62, configurable: true })
    visualViewport!.dispatchEvent(new Event('resize'))
  })
  const bottom = () => sheet.evaluate((panel) => panel.getBoundingClientRect().bottom)
  assert.equal(await bottom(), 844)
  await sheet.getByText('Server and profile').click()
  await sheet.getByLabel('Signaling server').focus()
  await page.evaluate(() => visualViewport!.dispatchEvent(new Event('resize')))
  assert.equal(await bottom(), 844)
  await page.evaluate(() => {
    Object.defineProperty(visualViewport!, 'height', { value: 510, configurable: true })
    visualViewport!.dispatchEvent(new Event('resize'))
  })
  assert.equal(await bottom(), 510)
  await picker.focus()
  assert.equal(await bottom(), 844)
  await sheet.locator('.backup-body').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await click('I have a code')
  await sheet.getByLabel('Storage peer code').waitFor()
  assert.equal(await sheet.locator('.backup-body').evaluate((el) => el.scrollTop), 0)
  assert.equal(await bottom(), 844)
})

test('native focus and keyboard dismissal do not scroll or resize a sliding sheet', async (t) => {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'no-preference',
  })
  page.setDefaultTimeout(4500)
  await page.goto(server.resolvedUrls!.local[0])
  // Pause at the first keyframe so showModal's focus behavior can be measured
  // independently of the frame rate on the test machine.
  await page.addStyleTag({ content: 'dialog[open] > .panel {animation-play-state: paused !important}' })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  async function openSheet(name: string) {
    await click(name)
    const frames = await page.locator('dialog[open] > .panel').evaluate((panel) => {
      const dialog = panel.parentElement!
      const animation = panel.getAnimations()[0]
      const duration = Number(animation.effect!.getComputedTiming().duration)
      return [0, 0.25, 0.5, 1].map((progress) => {
        animation.currentTime = duration * progress
        if (progress === 0.5) {
          // The keyboard from the preceding form finishes retracting.
          Reflect.deleteProperty(visualViewport!, 'height')
          visualViewport!.dispatchEvent(new Event('resize'))
        }
        const { top, height } = panel.getBoundingClientRect()
        return { top, height, scroll: dialog.scrollTop }
      })
    })
    assert.ok(Math.abs(frames[0].top - 844) < 1, name)
    for (const [i, frame] of frames.entries()) {
      assert.equal(frame.scroll, 0, name)
      assert.ok(Math.abs(frame.height - frames[0].height) < 0.1, name)
      if (i) assert.ok(frame.top < frames[i - 1].top, name)
    }
    assert.ok(Math.abs(frames[3].top + frames[3].height - 844) < 1, name)
  }
  await openSheet('Add to Home Screen')
  await click('Done')
  await click('Start fresh')
  await click('Skip and set up manually')
  await click('Create goal')
  await openSheet('Choose icon')
  await click('Close')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.focused')!).transform === 'none')
  const keyboard = () =>
    page.evaluate(() => {
      Object.defineProperty(visualViewport!, 'height', { value: 510, configurable: true })
      visualViewport!.dispatchEvent(new Event('resize'))
    })
  await page.getByLabel('Goal name').focus()
  await keyboard()
  assert.equal(await page.locator('footer').evaluate((el) => el.getBoundingClientRect().bottom), 510)
  await openSheet('Add metric')
  await page.getByLabel('Metric name').focus()
  await keyboard()
  assert.equal(await page.locator('dialog[open]').evaluate((el) => el.clientHeight), 510)
  assert.equal(await page.evaluate(() => document.documentElement.clientHeight), 844)
})

test(
  'offline JSON export, import, cancellation and reset replace only the local installation',
  { timeout: 45000 },
  async (t) => {
    const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    t.after(async () => {
      await browser.close()
      server.close()
    })
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(5500)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    const sheet = page.getByRole('dialog')
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(server.resolvedUrls!.local[0])
    await click('Start fresh')
    await click('Skip and set up manually')
    await click('Create goal')
    await page.getByLabel('Goal name').fill('Private habit')
    await click('Create goal')
    await click('Add one to Private habit')
    await page.getByText('1 of 1 · Done').waitFor()
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.context().setOffline(true)
    await click('Settings')
    await click('Recovery key')
    const secret = await sheet.locator('code').first().innerText()
    assert.match(secret, /^habit1\./)
    await click('Done')
    await click('Export backup')
    const downloaded = page.waitForEvent('download')
    await sheet.getByRole('link', { name: 'Download backup' }).click()
    assert.equal(await sheet.locator('code').count(), 0)
    const file = await downloaded
    const buffer = await readFile(await file.path())
    assert.ok(file.suggestedFilename().endsWith('.json'))
    assert.ok(buffer.includes('Private habit') && !buffer.includes(secret))
    await click('Done')
    await click('Reset Habit')
    await click('Close')
    await click('Day')
    await click('Private habit')
    await click('Undo')
    await page.getByText('0 of 1', { exact: true }).waitFor()
    await click('Settings')
    await click('Import backup file')
    await sheet
      .locator('input[type=file]')
      .setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer })
    assert.equal(await sheet.getByLabel('Recovery key').count(), 0)
    await click('Check backup')
    await sheet.getByText(/1 goal.*1 check-in/).waitFor()
    await click('Replace and restore')
    await page.getByText('1 of 1 · Done').waitFor()
    await click('Settings')
    await page.getByText('This device', { exact: true }).click()
    await page.getByText(/Owner ·/).waitFor()
    await click('Recovery key')
    assert.notEqual(await sheet.locator('code').first().innerText(), secret)
    await click('Done')
    // Simulate a tab suspended by the OS, so it misses the reset notification.
    const stale = await page.context().newPage()
    stale.setDefaultTimeout(5500)
    await stale.addInitScript(() => Object.defineProperty(window, 'BroadcastChannel', { value: undefined }))
    await stale.goto(page.url())
    await stale.getByRole('button', { name: 'Settings' }).click()
    await stale.getByRole('button', { name: 'Reset Habit' }).click()

    // Abort after clearing has started. The previous identity and journal
    // must still open, and the user must be able to retry.
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.clear
      IDBObjectStore.prototype.clear = function () {
        IDBObjectStore.prototype.clear = original
        const request = original.call(this)
        request.addEventListener('success', () => this.transaction.abort())
        return request
      }
    })
    await click('Reset Habit')
    await click('Delete local data')
    await sheet.getByRole('alert').waitFor()
    await page.reload()
    await click('Day')
    await page.getByText('1 of 1 · Done').waitFor()
    await click('Settings')
    await click('Reset Habit')
    await click('Delete local data')
    await page.getByText('Welcome to Habit').waitFor()
    await stale.getByRole('button', { name: 'Delete local data' }).click()
    await stale.getByText(/changed in another window/).waitFor()
    await stale.close()
    await click('Sync or restore')
    await click('Import backup file')
    await sheet.getByLabel('Backup file').waitFor()
    await click('Close')
    await click('Start fresh')
    await click('Skip and set up manually')
    await page.getByText('Start with one habit').waitFor()
    assert.equal(await page.getByText('Private habit').count(), 0)
    assert.deepEqual(errors, [])
  },
)

test('an update refreshes open windows and keeps the new shell offline', { timeout: 20000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'habit-update-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  await cp('dist', dir, { recursive: true })
  const server = await preview({
    build: { outDir: dir },
    preview: { host: '127.0.0.1', port: 0, open: false },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    channel: process.env.CHROME ? undefined : 'chrome',
  })
  t.after(() => browser.close())
  const context = await browser.newContext()
  const page = await context.newPage()
  const url = server.resolvedUrls!.local[0]
  let loads = 0
  page.on('load', () => loads++)
  await page.goto(url)
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
  assert.equal(loads, 1)
  await page.getByRole('button', { name: 'Start fresh' }).click()
  await page.getByRole('button', { name: 'Skip and set up manually' }).click()
  await page.getByRole('button', { name: 'Goals', exact: true }).click()
  const draft = await context.newPage()
  await draft.goto(url + 'goals#new=goal')
  await draft.getByLabel('Goal name').fill('Keep this draft')
  const second = await context.newPage()
  await second.goto(url + 'settings')
  await second.locator('nav [aria-current="page"]').filter({ hasText: 'Settings' }).waitFor()
  const html = join(dir, 'index.html')
  const worker = join(dir, 'sw.js')
  await writeFile(html, (await readFile(html, 'utf8')).replace('<title>Habit', '<title>Updated'))
  await writeFile(worker, (await readFile(worker, 'utf8')).replace('prefix + ', "prefix + 'updated-' + "))
  await second.evaluate(() => window.dispatchEvent(new Event('online')))
  for (const [tab, screen] of [
    [page, 'Goals'],
    [second, 'Settings'],
  ] as const) {
    await tab.waitForFunction(() => document.title === 'Updated', undefined, { timeout: 6000 })
    assert.equal(tab.url(), url + screen.toLowerCase())
    await tab.locator('nav [aria-current="page"]').filter({ hasText: screen }).waitFor()
  }
  await page.waitForLoadState()
  assert.equal(loads, 2)
  assert.equal(await draft.title(), 'Habit')
  assert.equal(await draft.getByLabel('Goal name').inputValue(), 'Keep this draft')
  draft.once('dialog', (dialog) => dialog.accept())
  await draft.getByRole('button', { name: 'Goals', exact: true }).click()
  await draft.waitForFunction(() => document.title === 'Updated', undefined, { timeout: 6000 })
  assert.equal(draft.url(), url + 'goals')
  await context.setOffline(true)
  await page.reload()
  assert.equal(await page.title(), 'Updated')
  await page.locator('nav [aria-current="page"]').filter({ hasText: 'Goals' }).waitFor()
})

test(
  'paired v4 storage migrates once, appends edits and leaves journal rows alone on settings changes',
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
    page.setDefaultTimeout(6000)
    await page.clock.setFixedTime(new Date('2027-01-06T15:40:00Z'))
    await page.goto(url + 'manifest.webmanifest')
    const goal = createCountGoal(createSnapshot('paired', 'UTC'), {
      title: 'Walk',
      emoji: '🎯',
      target: 2,
      start: '2027-01-06',
      weekly: false,
    })
    const state = await initialize('paired', 'UTC', [goal.lastOperation!], 'Owner')
    const other = await enrollment('Tablet', 'edit')
    state.profile = await admit(state.profile, other.public, other.label, other.access)
    state.automatic = false
    await page.evaluate(
      async (state) => {
        const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
          'encrypt',
          'decrypt',
        ])
        async function seal(location: string, value: unknown) {
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const encoder = new TextEncoder()
          const ciphertext = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: encoder.encode('habit-local-v1/' + location) },
            key,
            encoder.encode(JSON.stringify(value)),
          )
          return { format: 1, iv, ciphertext }
        }
        const home = await seal('profile', { accountId: 'paired', timeZone: 'UTC' })
        const data = await seal('replica/7', state)
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('habit-local-preview', 4)
          const names = ['profile', 'keys', 'journal', 'replica']
          open.onupgradeneeded = () => names.forEach((name) => open.result.createObjectStore(name))
          open.onsuccess = () => {
            const tx = open.result.transaction(names, 'readwrite')
            tx.objectStore('profile').put(home, 'home')
            tx.objectStore('keys').put(key, 'local')
            tx.objectStore('replica').put({ generation: 7, data }, 'active')
            tx.oncomplete = () => {
              open.result.close()
              resolve()
            }
            tx.onabort = () => reject(tx.error)
          }
          open.onerror = () => reject(open.error)
        })
      },
      JSON.parse(JSON.stringify(state)),
    )
    const rows = () =>
      page.evaluate(
        () =>
          new Promise<string[]>((resolve, reject) => {
            const open = indexedDB.open('habit-local-preview')
            open.onsuccess = () => {
              const tx = open.result.transaction(['updates', 'replica'])
              const updates = tx.objectStore('updates').getAll()
              const old = tx.objectStore('replica').get('active')
              tx.oncomplete = () => {
                open.result.close()
                if (old.result) reject(new Error('Legacy replica still stored'))
                else resolve(updates.result.map((row) => row.iv.join()))
              }
              tx.onabort = () => reject(tx.error)
            }
          }),
      )
    await page.goto(url)
    const log = page.getByRole('button', { name: 'Add one to Walk' })
    await log.waitFor()
    const original = await rows()
    assert.equal(original.length, 1)
    await log.click()
    await page.getByText('1 of 2', { exact: true }).waitFor()
    const updated = await rows()
    assert.equal(updated.length, 2)
    assert.equal(updated[0], original[0])
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByText('2 pending · Saved on this device').waitFor()
    const toggle = page.getByRole('switch', { name: 'Automatic sync' })
    await toggle.click()
    await page.getByText('Not connected', { exact: true }).waitFor()
    await page.reload()
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByText('2 pending · Saved on this device').waitFor()
    assert.ok(await toggle.isChecked())
    assert.deepEqual(await rows(), updated)
    await page.getByText('This device', { exact: true }).click()
    await page.getByText('Owner · ' + state.profile.deviceId).waitFor()
  },
)

test(
  'startup reads only the checkpoint tail and recovers from a damaged local cache',
  { timeout: 30000 },
  async (t) => {
    const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
    t.after(() => server.close())
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await page.clock.setFixedTime(new Date('2027-01-06T15:40:00Z'))
    const url = server.resolvedUrls!.local[0]
    await page.goto(url + 'manifest.webmanifest')
    const date = '2027-01-06'
    const goal = createCountGoal(createSnapshot('rolling', 'UTC'), {
      title: 'Stretch',
      emoji: '🎯',
      target: 101,
      start: date,
      weekly: false,
    })
    const task = dayView(goal, date).daily[0]
    const operations = [
      goal.lastOperation!,
      ...Array.from({ length: 99 }, () => logCheck(goal, task, date).lastOperation!),
    ]
    await page.evaluate(
      (ops) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('habit-local-preview', 1)
          open.onupgradeneeded = () => {
            open.result.createObjectStore('profile').put({ accountId: 'rolling', timeZone: 'UTC' }, 'home')
            const journal = open.result.createObjectStore('journal')
            ops.forEach((op, i) => journal.put(op, i + 1))
          }
          open.onsuccess = () => {
            open.result.close()
            resolve()
          }
          open.onerror = () => reject(open.error)
        }),
      operations,
    )
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'replica' && key === 'checkpoint' && value.data.ciphertext instanceof ArrayBuffer) {
          this.transaction.addEventListener('complete', () => {
            document.documentElement.dataset.checkpoint = String(value.generation)
          })
        }
        return put.call(this, value, key)
      }
      const original = IDBObjectStore.prototype.getAll
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === 'updates') {
          const range = args[0]
          document.documentElement.dataset.after = String(range instanceof IDBKeyRange ? range.lower : -1)
        }
        return original.apply(this, args)
      }
    })
    await page.goto(url)
    await page.getByText('99 of 101', { exact: true }).waitFor()
    const waitForCheckpoint = (count: number) =>
      page.waitForFunction((value) => document.documentElement.dataset.checkpoint === String(value), count)
    await waitForCheckpoint(1)
    await page.getByRole('button', { name: 'Add one to Stretch' }).click()
    await page.getByText('100 of 101', { exact: true }).waitFor()
    await page.reload()
    await page.getByText('100 of 101', { exact: true }).waitFor()
    assert.equal(await page.locator('html').getAttribute('data-after'), '1')
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('habit-local-preview')
          open.onsuccess = () => {
            const tx = open.result.transaction('replica', 'readwrite')
            const store = tx.objectStore('replica')
            const req = store.get('checkpoint')
            req.onsuccess = () => {
              new Uint8Array(req.result.data.ciphertext)[0] ^= 1
              store.put(req.result, 'checkpoint')
            }
            tx.oncomplete = () => {
              open.result.close()
              resolve()
            }
            tx.onabort = () => reject(tx.error)
          }
        }),
    )
    await page.reload()
    await page.getByText('100 of 101', { exact: true }).waitFor()
    assert.equal(await page.locator('html').getAttribute('data-after'), '0')
    await waitForCheckpoint(2)
    await page.reload()
    await page.getByText('100 of 101', { exact: true }).waitFor()
    assert.equal(await page.locator('html').getAttribute('data-after'), '2')
  },
)

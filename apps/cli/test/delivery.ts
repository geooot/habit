import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright-core'
import { listen } from '../../server/src/server.ts'
import { openStore, readStore } from '../src/store.ts'

test(
  'offline web check-in survives a restart on the sync-only peer and reaches a separate CLI',
  { timeout: 100000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'habit-delivery-'))
    const server = await listen({ port: 0 })
    const children = new Set<ReturnType<typeof spawn>>()
    t.after(async () => {
      for (const child of children) child.kill('SIGKILL')
      await server.close()
      await rm(dir, { recursive: true, force: true })
    })
    function command(name: string, ...args: string[]) {
      const child = spawn(process.execPath, ['dist/main.js', '--dir', join(dir, name), ...args])
      children.add(child)
      let out = '',
        err = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      child.stderr.on('data', (chunk) => (err += chunk))
      const done = once(child, 'close').then(([code]) => {
        children.delete(child)
        return code
      })
      return {
        child,
        done,
        async wait(pattern: RegExp) {
          const deadline = Date.now() + 20000
          while (Date.now() < deadline) {
            const found = pattern.exec(err + '\n' + out)
            if (found) return found[1]
            if (!children.has(child)) break
            await delay(50)
          }
          throw new Error('CLI did not report ' + pattern + ' ' + err + ' ' + out)
        },
        async result(expected = 0) {
          assert.equal(await done, expected, err + ' ' + out)
          return expected ? err : out
        },
      }
    }
    const openPhone = () =>
      chromium.launchPersistentContext(join(dir, 'phone'), {
        executablePath: process.env.CHROME,
        channel: process.env.CHROME ? undefined : 'chrome',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      })
    const browser = await openPhone()
    t.after(() => browser.close())
    const page = browser.pages()[0]
    page.setDefaultTimeout(18000)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(server.url)
    await button('Get started').click()
    await button('Continue to Habit').click()
    await button('Create goal').click()
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.getByLabel('Goal name').fill('Brush teeth')
    await page.getByLabel('How will you track it?').selectOption('count')
    await page.getByRole('spinbutton', { name: /^Target/ }).fill('2')
    await button('Create goal').click()
    await button('Add one to Brush teeth').waitFor()
    await button('Settings').click()
    async function pair(name: string, access: string) {
      const cli = command(name, 'pair', '--server', server.url, '--access', access, '--label', name)
      const code = await cli.wait(/Device code (\S+)/)
      await button('Pair a device').click()
      await page.getByLabel('Device code').fill(code)
      await button('Review device').click()
      const comparison = await cli.wait(/Compare on both devices: (.+)\nMatch\? Type yes to pair/)
      assert.equal(await page.locator('code[aria-label="Verification"]').textContent(), comparison)
      cli.child.stdin.write('yes\n')
      await button('Match and approve').click()
      assert.match(await cli.result(), /Paired and synchronized/)
      await page.getByText('Device paired and synced').waitFor()
    }
    try {
      await button('Storage peers').click()
      const setup = page.getByRole('dialog')
      const cmd = setup.locator('code[aria-label="Setup command"]')
      assert.equal(await cmd.innerText(), "pnpm habit storage --server '" + server.url + "'")
      await setup.getByText('Server and profile').click()
      const address = setup.getByLabel('Signaling server')
      await address.fill('http://unsafe.example')
      assert.equal(await setup.getByText('Copy command').count(), 0)
      await address.fill('https://habit.example/')
      assert.match(await cmd.innerText(), /--server 'https:\/\/habit.example'$/)
      await address.fill(server.url)
      await setup.getByLabel('Installation').selectOption('nixos')
      assert.match(await cmd.innerText(), /habit-peer .*--profile default storage pair/)
      const profileName = setup.getByLabel('Profile name')
      for (const invalid of ['default', 'hosted', '../invalid', 'bad; echo secret']) {
        await profileName.fill(invalid)
        assert.equal(await cmd.count(), 0)
      }
      await profileName.fill('family')
      assert.match(
        await cmd.innerText(),
        /profile create family &&\nsudo .*--profile family storage pair --label family/,
      )
      await setup.getByLabel('Create this profile first').uncheck()
      assert.doesNotMatch(await cmd.innerText(), /profile create/)
      assert.match(await cmd.innerText(), /--profile family storage pair/)
      await profileName.fill('')
      await setup.getByText('Server and profile').click()
      await setup.getByLabel('Installation').selectOption('installed')
      assert.equal(await cmd.innerText(), "habit storage --server '" + server.url + "'")
      await button('I have a code').click()
      const wrong = command('Wrong', 'pair', '--server', server.url, '--access', 'read')
      await setup.getByLabel('Storage peer code').fill(await wrong.wait(/Device code (\S+)/))
      await button('Review storage peer').click()
      await setup.getByText(/Use a sync-only storage code/).waitFor()
      assert.equal(await setup.getByText('Match and approve').count(), 0)
      wrong.child.kill()
      await wrong.done
      const initial = command('Homelab', 'storage', '--server', server.url)
      await setup.getByLabel('Storage peer code').fill(await initial.wait(/Device code (\S+)/))
      await button('Review storage peer').click()
      const verification = await initial.wait(/Compare on both devices: (.+)\nMatch\? Type yes to pair/)
      assert.equal(await setup.locator('code[aria-label="Verification"]').textContent(), verification)
      initial.child.stdin.write('yes\n')
      await button('Match and approve').click()
      const firstId = await initial.wait(/Listening as (\S+)/)
      await button('Check connection').click()
      await setup.getByText('Storage is ready').waitFor()
      await button('View recovery key').click()
      assert.equal(await setup.locator('code[aria-label="Storage peer ID"]').innerText(), firstId)
      await button('Done').click()
      initial.child.kill()
      await initial.done
      await page.getByRole('switch').click()
      await page.locator('input[role=switch]:not(:checked):enabled').waitFor()
      await pair('Laptop', 'log')
      assert.match(await command('Laptop', 'storage').result(1), /sync-only profile/)
      const goal = (target = '3') => [
        'create-goal',
        '--title',
        'Morning walk',
        '--repeat',
        'weekly',
        '--target',
        target,
        '--key',
        'morning-walk',
      ]
      assert.match(await command('Laptop', ...goal()).result(1), /lacks goals access/)
      const restricted = new Client({ name: 'restricted', version: '1' })
      try {
        await restricted.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: ['dist/main.js', '--dir', join(dir, 'Laptop'), 'mcp', 'serve'],
          }),
        )
        const denied = await restricted.callTool({
          name: 'habit_create_goal',
          arguments: { title: 'Walk', repeat: 'daily', target: 1, key: 'walk' },
        })
        assert.equal(denied.isError, true)
        assert.deepEqual(denied.structuredContent, { error: 'access_denied' })
        const edit = await restricted.callTool({
          name: 'habit_update_goal',
          arguments: { goalId: 'any', emoji: '🪥', key: 'change-icon' },
        })
        assert.equal(edit.isError, true)
        assert.deepEqual(edit.structuredContent, { error: 'access_denied' })
      } finally {
        await restricted.close()
      }
      await pair('Agent', 'edit')
      const created = JSON.parse(await command('Agent', ...goal()).result())
      assert.ok(created.pending && created.goalId && created.itemId)
      assert.deepEqual(JSON.parse(await command('Agent', ...goal()).result()), created)
      assert.match(await command('Agent', ...goal('4')).result(1), /Key already used/)
      assert.match(await command('Agent', ...goal('0')).result(1), /positive whole number/)
      const ownerId = JSON.parse(await command('Agent', 'devices').result()).find(
        (device: { capabilities: string[] }) => device.capabilities.includes('manage'),
      ).deviceId
      await command('Agent', 'sync', '--peer', ownerId).result()
      await page.locator('.device-row').filter({ hasText: 'Agent' }).getByText('Sync now').click()
      await page
        .getByText(/Up to date|Queued for delivery/)
        .first()
        .waitFor()
      await button('Day').click()
      await button('Add one to Morning walk').waitFor()
      await page.getByText('0 of 3', { exact: true }).waitFor()
      await browser.setOffline(true)
      await button('Add one to Brush teeth').click()
      await page.getByText('1 of 2', { exact: true }).waitFor()
      await page.reload()
      await page.getByText('1 of 2', { exact: true }).waitFor()
      await browser.setOffline(false)
      const storage = command('Homelab', 'storage')
      const id = await storage.wait(/Listening as (\S+)/)
      assert.equal(id, firstId)
      await button('Settings').click()
      await page.locator('.device-row').filter({ hasText: 'Homelab' }).getByText('Sync now').click()
      await page.getByText('Synced with device').waitFor()
      await storage.wait(/Synchronized/)
      await browser.close()
      storage.child.kill()
      await storage.done
      assert.deepEqual(errors, [])
      assert.match(await command('Homelab', 'due').result(1), /encrypted records only/)
      const laptopId = (await readStore(join(dir, 'Laptop')))!.state.profile.deviceId
      const folder = join(dir, 'Homelab')
      const store = await openStore(folder)
      try {
        const { profile, peer } = store.data!.state
        assert.equal(profile.secret, undefined)
        assert.equal(profile.receiving, undefined)
        assert.ok(profile.members.some((m) => m.device.deviceId === laptopId))
        assert.ok(!JSON.stringify(peer).includes('Brush teeth'))
        assert.equal((await stat(join(folder, 'profile.blob'))).mode & 0o777, 0o600)
        assert.ok(!(await readFile(join(folder, 'profile.blob'))).includes(profile.accountId))
      } finally {
        store.close()
      }
      const due = async () => JSON.parse(await command('Laptop', 'due').result()).daily[0]
      assert.equal((await due()).score, 0)
      const restarted = command('Homelab', 'storage', 'serve', '--all')
      assert.equal(await restarted.wait(/Listening as (\S+)/), id)
      await command('Laptop', 'sync', '--peer', id).result()
      const task = await due()
      assert.equal(task.score, 0.5)
      const log = async () =>
        JSON.parse(await command('Laptop', 'log', '--item', task.itemId, '--key', 'after-dinner').result())
      assert.equal((await log()).entryId, (await log()).entryId)
      assert.equal((await due()).score, 1)
      await command('Laptop', 'sync', '--peer', id).result()
      const phone = await openPhone()
      t.after(() => phone.close())
      const owner = phone.pages()[0]
      owner.setDefaultTimeout(12000)
      await owner.goto(server.url)
      await owner.getByRole('button', { name: 'Settings' }).click()
      await owner.getByRole('switch').click()
      await owner.getByRole('button', { name: 'Day', exact: true }).click()
      await owner.getByText('2 of 2 · Done').waitFor()
      await owner.getByRole('button', { name: 'Settings' }).click()
      owner.once('dialog', (dialog) => dialog.accept())
      await owner.locator('.device-row').filter({ hasText: 'Laptop' }).getByText('Revoke').click()
      await owner.getByText(/Device revoked/).waitFor()
      const press = (name: string) => owner.getByRole('button', { name, exact: true }).click()
      await press('Recovery key')
      const recoveryKey = await owner.locator('code[aria-label="Recovery key"]').innerText()
      assert.equal(await owner.locator('code[aria-label="Storage peer ID"]').innerText(), id)
      await press('Back up now')
      await owner.getByRole('dialog').getByText('Synced with device').waitFor()
      await press('Done')
      await press('Reset Habit')
      await press('Delete local data')
      await owner.getByText('Welcome to Habit').waitFor()
      await press('Sync or restore')
      await press('Import from storage peer')
      await owner.getByLabel('Storage peer ID').fill(id)
      await owner.getByLabel('Recovery key').fill(recoveryKey)
      await press('Check backup')
      await owner.getByText(/2 goals.*2 check-ins/).waitFor()
      await press('Replace and restore')
      await owner.getByText('2 of 2 · Done').waitFor()
      await press('Settings')
      await owner.getByText('This device', { exact: true }).click()
      await owner.getByText(/Owner ·/).waitFor()
      assert.equal(await owner.locator('.device-row').count(), 0)
      assert.equal(await owner.getByText(ownerId, { exact: false }).count(), 0)
      // Restore creates a new account. Pair it without interrupting the old account's listener.
      const peer = (...args: string[]) => command('Homelab', ...args)
      await peer('profile', 'create', 'family').result()
      await peer('profile', 'switch', 'family').result()
      assert.match(await peer('profile', 'list').result(), /\* family/)
      assert.equal(JSON.parse(await peer('storage', 'status').result()).paired, false)
      const family = peer('storage', 'pair', '--server', server.url)
      await press('Storage peers')
      await press('I have a code')
      await owner.getByLabel('Storage peer code').fill(await family.wait(/Device code (\S+)/))
      await press('Review storage peer')
      const comparison = await family.wait(/Compare on both devices: (.+)\nMatch\? Type yes to pair/)
      assert.equal(await owner.getByLabel('Verification').innerText(), comparison)
      family.child.stdin.write('yes\n')
      await press('Match and approve')
      await family.result()
      await restarted.wait(/Serving storage profile family/)
      await press('Check connection')
      await owner.getByText('Storage is ready').waitFor()
      await press('Done')
      await owner
        .locator('.device-row')
        .getByText(/Last sync/)
        .waitFor()
      const familyStatus = JSON.parse(await peer('storage', 'status').result())
      assert.ok(familyStatus.lastSync)
      assert.notEqual(familyStatus.deviceId, id)
      assert.equal(JSON.parse(await peer('--profile', 'default', 'storage', 'status').result()).deviceId, id)
      assert.match(await peer('profile', 'create', '../bad').result(1), /Names allow/)
      await peer('profile', 'switch', 'default').result()
      restarted.child.kill()
      await restarted.done
      const broken = join(folder, 'profiles', 'broken', 'storage')
      await mkdir(broken, { recursive: true, mode: 0o700 })
      await writeFile(join(broken, 'profile.blob'), 'keep this file')
      const all = peer('storage', 'serve', '--all')
      await all.wait(new RegExp('Listening as ' + id))
      await all.wait(new RegExp('Listening as ' + familyStatus.deviceId))
      await all.wait(/Cannot serve profile broken: Missing profile key/)
      assert.equal(await readFile(join(broken, 'profile.blob'), 'utf8'), 'keep this file')
      await assert.rejects(stat(join(broken, 'local.key')), { code: 'ENOENT' })
      all.child.kill()
      await all.done
      // Simulate the previous Nix enrollment layout without changing either key or identity.
      await rename(join(folder, 'profiles', 'family', 'storage'), join(folder, 'hosted'))
      const legacy = peer('storage', 'serve', '--all')
      await legacy.wait(/Serving storage profile hosted/)
      await legacy.wait(new RegExp('Listening as ' + familyStatus.deviceId))
      legacy.child.kill()
      await legacy.done
      await phone.close()
      const revoked = await openStore(folder)
      try {
        const { profile } = revoked.data!.state
        assert.equal(profile.epoch, 2)
        // Only readers can open retired signing records. The storage peer
        // must see the new membership without the revoked laptop.
        assert.ok(!profile.members.some((m) => m.device.deviceId === laptopId))
        assert.equal(profile.history, undefined)
        assert.match(await command('Laptop', 'sync', '--peer', id).result(1), /access denied/)
        assert.equal(profile.secret, undefined)
      } finally {
        revoked.close()
      }
    } catch (error) {
      if (!page.isClosed()) console.error(errors, await page.locator('body').innerText())
      throw error
    }
  },
)

test(
  'browsers using different hostnames pair by QR, automatically converge on the latest correction',
  { timeout: 60000 },
  async (t) => {
    const server = await listen({ port: 0 })
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    t.after(async () => {
      await browser.close()
      await server.close()
    })
    const pages = await Promise.all(
      [server.url, server.url.replace('127.0.0.1', 'localhost')].map(async (address) => {
        const page = await browser.newPage({
          viewport: { width: 375, height: 812 },
          hasTouch: true,
          isMobile: true,
        })
        page.setDefaultTimeout(8500)
        await page.goto(address)
        return page
      }),
    )
    const [a, b] = pages
    assert.notEqual(new URL(a.url()).origin, new URL(b.url()).origin)
    const click = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).click()
    await click(a, 'Get started')
    await click(a, 'Continue to Habit')
    await click(a, 'Create goal')
    await a.getByLabel('Goal name').fill('Walk')
    await click(a, 'Create goal')
    await click(a, 'Add one to Walk')
    await a.getByText('1 of 1 · Done').waitFor()
    await click(a, 'Settings')
    await click(a, 'Pair a device')
    assert.equal(await a.getByText('Join an existing account').count(), 0)
    await b.setViewportSize({ width: 820, height: 1024 })
    await click(b, 'Sync or restore')
    await click(b, 'Sync an existing setup')
    const cancelled = await b.locator('code').textContent()
    const sheet = b.getByRole('dialog')
    assert.equal(await sheet.getByRole('button', { name: 'Cancel' }).count(), 0)
    await click(b, 'Close')
    await sheet.waitFor({ state: 'hidden' })
    await b.setViewportSize({ width: 375, height: 568 })
    await click(b, 'Sync or restore')
    await click(b, 'Sync an existing setup')
    const code = await b.locator('code').textContent()
    assert.notEqual(code, cancelled)
    const qrCode = b.getByAltText('Habit pairing QR code')
    await qrCode.evaluate((img: HTMLImageElement) => img.decode())
    const size = await qrCode.boundingBox()
    assert.ok(size && size.width >= 180 && size.height === size.width)
    await b.setViewportSize({ width: 820, height: 1024 })
    const image = await qrCode.getAttribute('src')
    assert.match(image!, /^data:image\//)
    // Exercise the real decoder on the QR that the other browser rendered.
    // Only the camera input is simulated. First check the permission fallback.
    await a.evaluate(async (src) => {
      const qr = new Image()
      qr.src = src
      await qr.decode()
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 480
      const ctx = canvas.getContext('2d')!
      let attempts = 0
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: async () => {
          if (!attempts++) throw new DOMException('Camera blocked', 'NotAllowedError')
          const stream = canvas.captureStream(10)
          const track = stream.getVideoTracks()[0]
          const draw = () => {
            document.body.dataset.camera = track.readyState
            if (track.readyState === 'ended') return
            ctx.fillStyle = '#ddd'
            ctx.fillRect(0, 0, 640, 480)
            ctx.drawImage(qr, 172, 92, 296, 296)
            setTimeout(draw, 100)
          }
          draw()
          return stream
        },
      })
    }, image!)
    await click(a, 'Scan QR code')
    await a.getByText(/Camera access is off/).waitFor()
    await click(a, 'Enter code manually')
    await a.getByLabel('Device code').waitFor()
    await click(a, 'Scan QR code')
    const comparisons = await Promise.all(
      pages.map((p) => p.locator('code[aria-label="Verification"]').textContent()),
    )
    assert.equal(comparisons[0], comparisons[1])
    await a.waitForFunction(() => document.body.dataset.camera === 'ended')
    assert.equal(await a.getByRole('dialog').count(), 1)
    await sheet.getByRole('button', { name: 'Close' }).waitFor()
    await Promise.all(pages.map((p) => click(p, 'Match and approve')))
    await a.getByText('Device paired and synced').waitFor()
    await b.getByText('Joined and synced').waitFor()
    await click(b, 'Continue to Habit')
    await b.getByText('1 of 1 · Done').waitFor()
    await b.reload()
    await click(b, 'Settings')
    // Disconnect deliberately so both browsers can edit the same original.
    await Promise.all(pages.map((p) => p.getByText('Sync now', { exact: true }).waitFor()))
    await Promise.all(
      pages.map(async (p) => {
        await p.getByRole('switch').click()
        await p.locator('input[role=switch]:not(:checked):enabled').waitFor()
      }),
    )
    // Save on the guest last. Its correction should win even against the owner.
    for (const [i, p] of pages.entries()) {
      await click(p, 'Day')
      await click(p, 'Walk')
      await click(p, 'Edit')
      await p.getByText('Notes and difficulty (optional)').click()
      await p.getByLabel(/Notes/).fill(i ? 'Park' : 'Beach')
      await click(p, 'Save changes')
      await click(p, 'Settings')
    }
    // Each sync is independent. Check the inbox after both sends, even if the
    // other device was disconnected when the first one posted.
    for (const p of [a, b, a]) {
      await click(p, 'Sync now')
      await p
        .locator('.sync-message')
        .filter({ hasText: /Queued for delivery|Up to date/ })
        .first()
        .waitFor()
    }
    await Promise.all(
      pages.map(async (p) => {
        assert.equal(await p.getByText('Needs review').count(), 0)
        await p.reload()
        await click(p, 'Day')
        await click(p, 'Walk')
        await p.getByText('Park', { exact: true }).waitFor()
      }),
    )
  },
)

test(
  'desktop edits and undo reach a phone live, including after going offline',
  { timeout: 55000 },
  async (t) => {
    const server = await listen({ port: 0 })
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    t.after(async () => {
      await browser.close()
      await server.close()
    })
    const pages = await Promise.all(
      [server.url, server.url.replace('127.0.0.1', 'localhost')].map(async (address) => {
        const p = await browser.newPage({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        })
        p.setDefaultTimeout(9500)
        await p.goto(address)
        return p
      }),
    )
    const [phone, desktop] = pages
    const click = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).click()
    const both = (text: string) => Promise.all(pages.map((p) => p.getByText(text, { exact: true }).waitFor()))
    const tabs = (name: string) => Promise.all(pages.map((p) => click(p, name)))
    await tabs('Get started')
    await tabs('Continue to Habit')
    await click(phone, 'Create goal')
    await phone.getByLabel('Goal name').fill('Brush teeth')
    await phone.getByLabel('How will you track it?').selectOption('count')
    await phone.getByRole('spinbutton', { name: /^Target/ }).fill('2')
    await click(phone, 'Create goal')
    await phone.getByText('0 of 2', { exact: true }).waitFor()
    await tabs('Settings')
    await tabs('Pair a device')
    await click(desktop, 'Join an existing account')
    await phone.getByLabel('Device code').fill((await desktop.locator('code').textContent())!)
    await click(phone, 'Review device')
    const checks = await Promise.all(
      pages.map((p) => p.locator('code[aria-label="Verification"]').textContent()),
    )
    assert.equal(checks[0], checks[1])
    await tabs('Match and approve')
    await both('Sync now')
    await tabs('Sync now')
    await both('Queued for delivery')
    await tabs('Day')
    await click(desktop, 'Add one to Brush teeth')
    await both('1 of 2')
    await click(desktop, 'Add one to Brush teeth')
    await both('2 of 2 · Done')
    await click(desktop, 'Undo')
    await both('1 of 2')
    await click(phone, 'Add one to Brush teeth')
    await both('2 of 2 · Done')
    await click(phone, 'Undo')
    await both('1 of 2')
    await phone.context().setOffline(true)
    await click(desktop, 'Add one to Brush teeth')
    await desktop.getByText('2 of 2 · Done').waitFor()
    await phone.getByText('1 of 2', { exact: true }).waitFor()
    await phone.context().setOffline(false)
    await both('2 of 2 · Done')
    await phone.reload()
    await both('2 of 2 · Done')
    await tabs('Settings')
    await both('Sync now')
  },
)

test(
  'Settings pairs a stdio MCP peer and exchanges goals and check-ins with the owner',
  { timeout: 80000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'habit-mcp-'))
    const server = await listen()
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(15000)
    const args = ['dist/main.js', '--dir', dir, 'mcp']
    const pair = spawn(process.execPath, [...args, 'pair', '--server', server.url, '--access', 'edit'])
    const paired = once(pair, 'close')
    const client = new Client({ name: 'habit-test', version: '1' })
    t.after(async () => {
      pair.kill()
      await client.close()
      await browser.close()
      await server.close()
      await rm(dir, { recursive: true, force: true })
    })
    let output = ''
    pair.stderr.on('data', (chunk) => (output += chunk))
    async function wait(pattern: RegExp) {
      for (let i = 0; i < 300; i++) {
        const found = pattern.exec(output)
        if (found) return found[1]
        await delay(50)
      }
      throw new Error('Missing pairing prompt')
    }
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await page.goto(server.url)
    await click('Get started')
    await click('Set up with your agent')
    const guide = new URL('/llms.txt', server.url)
    assert.ok((await page.getByLabel('Setup prompt').inputValue()).includes(guide.href))
    const response = await fetch(guide)
    assert.match(response.headers.get('content-type')!, /^text\/plain/)
    assert.ok((await response.text()).includes('CLI download: ' + server.url + '/habit.mjs'))
    await click('Close')
    await click('Continue to Habit')
    await click('Settings')
    await click('Pair a device')
    await page.getByLabel('Device code').fill(await wait(/Device code (\S+)/))
    await click('Review device')
    const comparison = await wait(/Compare on both devices: (.+)\nMatch\?/)
    await page.getByLabel('Verification').waitFor()
    assert.equal(await page.getByLabel('Verification').textContent(), comparison)
    pair.stdin.write('yes\n')
    await click('Match and approve')
    assert.equal((await paired)[0], 0)
    await page.getByText('Device paired and synced').waitFor()
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...args, 'serve'] }))
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
      'habit_create_goal',
      'habit_due',
      'habit_goals',
      'habit_log',
      'habit_sync',
      'habit_update_goal',
    ])
    async function call(name: string, args: Record<string, unknown> = {}) {
      const reply = await client.callTool({ name, arguments: args })
      assert.ok(!reply.isError, JSON.stringify(reply.content))
      return reply.structuredContent as Record<string, unknown>
    }
    assert.equal((await call('habit_sync')).pending, 0)
    const goal = { title: 'Stretch', target: 3, repeat: 'weekly', key: 'stretch' }
    const created = await call('habit_create_goal', goal)
    assert.deepEqual(await call('habit_create_goal', goal), created)
    assert.equal(
      (await client.callTool({ name: 'habit_create_goal', arguments: { ...goal, target: 4 } })).isError,
      true,
    )
    const goals = (await call('habit_goals')).goals as Array<{ goalId: string }>
    assert.deepEqual(
      goals.map((g) => g.goalId),
      [created.goalId],
    )
    const check = { itemId: created.itemId, key: 'first' }
    const [first, retry] = await Promise.all([call('habit_log', check), call('habit_log', check)])
    assert.deepEqual(first, retry)
    const patch = { goalId: created.goalId, emoji: '🧘', key: 'stretch-icon' }
    const edited = await call('habit_update_goal', patch)
    assert.deepEqual(await call('habit_update_goal', patch), edited)
    assert.equal(edited.itemId, created.itemId)
    assert.equal((await call('habit_due')).pending, 3)
    assert.equal((await call('habit_sync')).pending, 0)
    await click('Day')
    await page.getByText('1 of 3', { exact: true }).waitFor()
    const uploaded = page.waitForResponse(
      (response) =>
        response.url() === server.url + '/mailbox' &&
        response.ok() &&
        !!response.request().postDataJSON()?.update,
    )
    await click('Add one to Stretch')
    await page.getByText('2 of 3', { exact: true }).waitFor()
    await uploaded
    await call('habit_sync')
    const tasks = (await call('habit_due')).weekly as Array<{ itemId: string; checkIns: number }>
    assert.equal(tasks[0].itemId, created.itemId)
    assert.equal(tasks[0].checkIns, 2)
    assert.ok(!('entries' in tasks[0]))
  },
)

for (const end of ['expiry', 'disconnect'])
  test(
    'downloaded CLI pairs as a temporary agent, edits offline and syncs back before ' + end,
    { timeout: 60000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'habit-agent-'))
      const server = await listen()
      const browser = await chromium.launch({
        executablePath: process.env.CHROME,
        channel: process.env.CHROME ? undefined : 'chrome',
      })
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        permissions: ['clipboard-read', 'clipboard-write'],
      })
      await context.addInitScript(() =>
        Object.defineProperty(window, 'RTCPeerConnection', { value: undefined }),
      )
      context.setDefaultTimeout(10000)
      let page = await context.newPage()
      t.after(async () => {
        await browser.close()
        await server.close()
        await rm(dir, { recursive: true, force: true })
      })
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      await page.goto(server.url)
      await click('Get started')
      if (end === 'disconnect') {
        await click('Continue to Habit')
        await click('Settings')
        await click('Agent access')
      } else await click('Set up with your agent')
      await click('Copy setup prompt')
      await page.getByText('Prompt copied').waitFor()
      const prompt = await page.evaluate(() => navigator.clipboard.readText())
      assert.ok(prompt.includes(server.url + '/llms.txt') && !prompt.includes('Bearer'))
      assert.match(prompt, /Keep going while edits are queued/)
      assert.match(prompt, /remind me once/)
      const guide = await (await fetch(server.url + '/llms.txt')).text()
      for (const instructions of [prompt, guide]) {
        assert.match(instructions, /foreground/)
        assert.match(instructions, /Habit pairing code/)
        assert.match(instructions, /code alone in a code block/)
        assert.match(instructions, /I have a code.*Review device/s)
        assert.match(instructions, /Approve agent/)
        assert.match(instructions, /Do not display any other JSON fields/)
        assert.doesNotMatch(instructions, /--background|show me only/i)
      }
      assert.ok(prompt.includes(end === 'expiry' ? 'Set up with your agent' : 'Settings → Agent access'))
      assert.match(guide, /sync --owner after each batch/)
      assert.match(guide, /one gentle reminder/)
      assert.match(guide, /awaitingOwner false/)
      const url = /^CLI download: (\S+)$/m.exec(guide)![1]
      const response = await fetch(url)
      assert.equal(response.status, 200)
      const bytes = new Uint8Array(await response.arrayBuffer())
      assert.equal(
        await (await fetch(url + '.sha256')).text(),
        createHash('sha256').update(bytes).digest('hex') + '  habit.mjs\n',
      )
      await writeFile(join(dir, 'habit.mjs'), bytes)
      const args = ['habit.mjs', '--dir', './profile']
      const pairArgs = [
        ...args,
        'pair',
        '--server',
        server.url,
        '--kind',
        'agent',
        '--access',
        'edit',
        '--label',
        'Test assistant',
        '--duration',
        '1h',
      ]
      async function foreground() {
        const child = spawn(process.execPath, pairArgs, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
        t.after(() => {
          if (child.exitCode === null) child.kill()
        })
        const done = once(child, 'close')
        const lines = createInterface({ input: child.stdout })
        const output: string[] = []
        lines.on('line', (line) => output.push(line))
        let errors = ''
        child.stderr.on('data', (chunk) => (errors += chunk))
        const [first] = await once(lines, 'line', { signal: AbortSignal.timeout(15000) })
        const { code } = JSON.parse(first)
        assert.deepEqual(JSON.parse(first), { code })
        assert.equal(child.exitCode, null)
        return {
          code,
          async complete() {
            assert.equal((await done)[0], 0, errors)
            assert.equal(output.length, 2)
            assert.deepEqual(JSON.parse(output[1]), { status: 'paired', synchronized: true })
            return errors
          },
        }
      }
      async function background() {
        const { stdout } = await promisify(execFile)(process.execPath, [...pairArgs, '--background'], {
          cwd: dir,
          timeout: 15000,
        })
        const { code, log, pid } = JSON.parse(stdout)
        assert.equal((await stat(log)).mode & 0o777, 0o600)
        // The launcher exited before the owner entered the code.
        process.kill(pid, 0)
        return {
          code,
          async complete() {
            for (let i = 0; i < 200; i++) {
              if ((await readFile(log, 'utf8')).includes('Paired and synchronized')) break
              await delay(50)
            }
            const output = await readFile(log, 'utf8')
            assert.match(output, /Paired and synchronized/)
            return output
          },
        }
      }
      const { code, complete } = await (end === 'expiry' ? foreground() : background())
      assert.match(code, /^[\w-]{16}$/)
      await click('I have a code')
      await page.getByLabel('Device code').fill(code)
      await click('Review device')
      await page.getByRole('combobox').selectOption('15')
      assert.equal(await page.getByLabel('Verification').count(), 0)
      await click('Approve agent')
      const output = await complete()
      assert.ok(!output.includes(code))
      assert.doesNotMatch(output, /Compare on both devices|Type yes|Device code/)
      const card = page.locator('.agent-session')
      await card.getByText('Test assistant', { exact: true }).waitFor()
      assert.equal(await page.getByLabel('Setup prompt').count(), 0)
      assert.equal(await page.getByRole('button', { name: 'I have a code' }).count(), 0)
      assert.ok(await card.getByText('Edit goals and entries').isVisible())
      assert.ok(await card.locator('time').getAttribute('datetime'))
      if (end === 'disconnect') {
        const sheet = page.getByRole('dialog')
        await sheet.getByText('Last sync').waitFor()
        await page.setViewportSize({ width: 320, height: 568 })
        assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth))
        assert.equal(await page.getByText('Check inbox', { exact: true }).count(), 0)
        await click('Pair another agent')
        await sheet.getByLabel('Setup prompt').waitFor()
        await click('Back to paired agents')
        await card.waitFor()
        await page.setViewportSize({ width: 390, height: 844 })
        await click('Close')
        await click('Day')
        await page.getByText('Test assistant · Agent paired').waitFor()
      } else {
        await page.getByRole('heading', { name: 'Agent paired' }).waitFor()
      }
      await page.close()
      async function cli(...command: string[]) {
        const { stdout } = await promisify(execFile)(process.execPath, [...args, ...command], {
          cwd: dir,
          timeout: 30000,
        })
        return JSON.parse(stdout)
      }
      const devices = await cli('devices')
      const agent = devices.find((d: { kind?: string }) => d.kind === 'agent')
      const remaining = Date.parse(agent.expiresAt) - Date.now()
      assert.ok(remaining > 14 * 60000 && remaining <= 15 * 60000)
      const input = JSON.stringify({ title: 'Walk', repeat: 'daily', target: 3, key: 'walk' })
      const goal = await cli('create-goal', '--json', input)
      assert.deepEqual(await cli('create-goal', '--json', input), goal)
      await cli('log', '--json', JSON.stringify({ itemId: goal.itemId, key: 'first' }))
      await cli('update-goal', '--json', JSON.stringify({ goalId: goal.goalId, emoji: '🚶', key: 'icon' }))
      assert.equal((await cli('goals')).goals.length, 1)
      assert.equal((await cli('due', '--json', '{}')).daily[0].checkIns, 1)
      page = await context.newPage()
      await page.goto(server.url)
      if (end === 'expiry') await page.getByRole('heading', { name: 'Agent paired' }).waitFor()
      assert.equal((await cli('sync', '--owner')).pending, 0)
      if (end === 'expiry') {
        await page.getByRole('heading', { name: '1 goal in Habit' }).waitFor()
        await page.locator('.intro-goals').getByText('Walk').waitFor()
        await page.reload()
        await page.locator('.intro-goals').getByText('Walk').waitFor()
        assert.equal(await page.getByLabel('Setup prompt').count(), 0)
        await click('Continue to Habit')
      }
      await page.getByText('Test assistant · Agent paired').waitFor()
      await page.getByText('1 of 3', { exact: true }).waitFor()
      if (end === 'disconnect') {
        // Each CLI exits while the owner is offline. Both queued deltas
        // must arrive in order, without a detached delivery worker.
        await page.close()
        await cli('log', '--json', JSON.stringify({ itemId: goal.itemId, key: 'second' }))
        const queued = await cli('sync', '--owner')
        assert.equal(queued.pending, 0)
        assert.equal(queued.awaitingOwner, true)
        await cli('log', '--json', JSON.stringify({ itemId: goal.itemId, key: 'third' }))
        assert.equal((await cli('sync', '--owner')).awaitingOwner, true)
        const waiting = await cli('sync', '--status')
        assert.equal(waiting.queued, 1)
        page = await context.newPage()
        await page.goto(server.url)
        await page.getByText('3 of 3 · Done', { exact: true }).waitFor()
        const delivered = await cli('sync', '--owner')
        assert.equal(delivered.pending, 0)
        assert.equal(delivered.awaitingOwner, false)
        assert.ok(delivered.lastOwnerSync > queued.lastOwnerSync)
        await click('Settings')
        await page.getByRole('button', { name: /^Agent access/ }).click()
        const sheet = page.getByRole('dialog')
        await sheet.getByText('Test assistant', { exact: true }).waitFor()
        assert.equal(await sheet.getByLabel('Setup prompt').count(), 0)
        page.once('dialog', (dialog) => dialog.accept())
        await sheet.getByRole('button', { name: 'Disconnect' }).click()
        await sheet.getByText(/Agent access has ended/).waitFor()
        await click('Close')
        await click('Day')
        await page.locator('.agent-status').waitFor({ state: 'hidden' })
        await page.reload()
        await page.getByText('3 of 3 · Done', { exact: true }).waitFor()
      } else {
        // Simulate the owner resuming after the membership deadline.
        await page.close()
        page = await context.newPage()
        await page.clock.setFixedTime(new Date(Date.parse(agent.expiresAt) + 1000))
        await page.goto(server.url)
        await click('Settings')
        await page.getByText('Paired devices', { exact: true }).waitFor()
        assert.equal(await page.getByText('Test assistant', { exact: true }).count(), 0)
      }
      assert.equal(await page.locator('.agent-status').count(), 0)
    },
  )

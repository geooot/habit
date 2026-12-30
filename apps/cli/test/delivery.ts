import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright-core'
import { listen } from '../../server/src/server.ts'
import { openStore } from '../src/store.ts'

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
    await button('Start fresh').click()
    await button('Skip and set up manually').click()
    await button('Create goal').click()
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.getByLabel('Goal name').fill('Brush teeth')
    await page.getByLabel('Target').fill('2')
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
      const address = setup.getByLabel('Signaling server')
      await address.fill('http://unsafe.example')
      assert.equal(await setup.getByText('Copy command').count(), 0)
      await address.fill('https://habit.example/')
      assert.match(await cmd.innerText(), /--server 'https:\/\/habit.example'$/)
      await address.fill(server.url)
      await setup.getByLabel('Installation').selectOption('nixos')
      assert.match(await cmd.innerText(), /habit-peer .*--access sync/)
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
      await button('Listen for a connection').click()
      await page.getByText('Listening', { exact: true }).waitFor()
      await command('Agent', 'sync', '--peer', ownerId).result()
      await page.getByText('Synced with device').waitFor()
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
      const folder = join(dir, 'Homelab')
      const store = await openStore(folder)
      try {
        const { profile, peer } = store.data!.state
        assert.equal(profile.secret, undefined)
        assert.equal(profile.receiving, undefined)
        assert.ok(!JSON.stringify(peer).includes('Brush teeth'))
        assert.equal((await stat(join(folder, 'profile.blob'))).mode & 0o777, 0o600)
        assert.ok(!(await readFile(join(folder, 'profile.blob'))).includes(profile.accountId))
      } finally {
        store.close()
      }
      const due = async () => JSON.parse(await command('Laptop', 'due').result()).daily[0]
      assert.equal((await due()).score, 0)
      const restarted = command('Homelab', 'serve')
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
      await owner.getByText('Synced with device').waitFor()
      await owner.getByRole('button', { name: 'Day', exact: true }).click()
      await owner.getByText('2 of 2 · Done').waitFor()
      await owner.getByRole('button', { name: 'Settings' }).click()
      owner.once('dialog', (dialog) => dialog.accept())
      await owner.locator('.device-row').filter({ hasText: 'Laptop' }).getByText('Revoke').click()
      await owner.getByText(/Device revoked here/).waitFor()
      await owner.getByText('Synced with device').waitFor()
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
      await phone.close()
      restarted.child.kill()
      await restarted.done
      const revoked = await openStore(folder)
      try {
        const { profile } = revoked.data!.state
        assert.equal(profile.epoch, 2)
        assert.equal(profile.members.filter((m) => m.device.revokedAt).length, 1)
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
    await click(a, 'Start fresh')
    await click(a, 'Skip and set up manually')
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
    await Promise.all(pages.map((p) => p.getByText('Connected', { exact: true }).waitFor()))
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
      await p.getByLabel(/Notes/).fill(i ? 'Park' : 'Beach')
      await click(p, 'Save changes')
      await click(p, 'Settings')
    }
    async function exchange(both = false) {
      if (both) await Promise.all(pages.map((p) => click(p, 'Sync now')))
      else {
        await click(b, 'Listen for a connection')
        await click(a, 'Sync now')
      }
      await Promise.all(pages.map((p) => p.getByText('Synced with device').waitFor()))
    }
    await exchange(true)
    await exchange()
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
    await tabs('Start fresh')
    await tabs('Skip and set up manually')
    await click(phone, 'Create goal')
    await phone.getByLabel('Goal name').fill('Brush teeth')
    await phone.getByLabel('Target').fill('2')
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
    await both('Connected')
    await tabs('Sync now')
    await both('Synced with device')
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
    await both('Connected')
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
    await click('Start fresh')
    const guide = new URL('/llms.txt', server.url)
    assert.ok((await page.getByLabel('Setup prompt').inputValue()).includes(guide.href))
    const response = await fetch(guide)
    assert.match(response.headers.get('content-type')!, /^text\/plain/)
    assert.ok((await response.text()).includes('MCP endpoint: ' + server.url + '/mcp'))
    await click('Skip and set up manually')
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
    await click('Add one to Stretch')
    await page.getByText('2 of 3', { exact: true }).waitFor()
    await call('habit_sync')
    const tasks = (await call('habit_due')).weekly as Array<{ itemId: string; checkIns: number }>
    assert.equal(tasks[0].itemId, created.itemId)
    assert.equal(tasks[0].checkIns, 2)
    assert.ok(!('entries' in tasks[0]))
  },
)

test(
  'browser MCP isolates sessions, resumes pairing and applies queued writes after approval',
  { timeout: 45000 },
  async (t) => {
    const server = await listen()
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    const endpoint = new URL('/mcp', server.url)
    const clients: Client[] = []
    t.after(async () => {
      for (const client of clients) await client.close()
      await browser.close()
      await server.close()
    })
    async function start() {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        permissions: ['clipboard-read', 'clipboard-write'],
      })
      context.setDefaultTimeout(6000)
      let page = await context.newPage()
      async function reopen() {
        page = await context.newPage()
        await page.goto(server.url)
      }
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      await page.goto(server.url)
      await click('Start fresh')
      await click('Copy setup prompt')
      await page.getByText('Prompt copied').waitFor()
      // Connect using only what the user pasted into the agent.
      const prompt = await page.evaluate(() => navigator.clipboard.readText())
      assert.ok(prompt === (await page.getByLabel('Setup prompt').inputValue()))
      assert.ok(prompt.includes(server.url + '/llms.txt'))
      assert.ok(prompt.includes('wait for my approval'))
      assert.ok(prompt.includes('as many as I want'))
      const address = /^MCP endpoint: (\S+)$/m.exec(prompt)?.[1]
      const authorization = /^Authorization: (Bearer [\w-]{32})$/m.exec(prompt)?.[1]
      assert.ok(address && authorization)
      assert.equal(address, endpoint.href)
      const headers = { Authorization: authorization }
      const transport = new StreamableHTTPClientTransport(new URL(address), { requestInit: { headers } })
      const client = new Client({ name: 'Test agent', version: '1' })
      clients.push(client)
      await page.reload()
      assert.equal(await page.getByLabel('Setup prompt').inputValue(), prompt)
      await page.close()
      await client.connect(transport)
      await reopen()
      await page.getByRole('dialog', { name: 'Allow this agent?' }).waitFor()
      await page.getByText('Test agent', { exact: true }).waitFor()
      assert.equal(await page.getByLabel('Setup prompt').count(), 0)
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const reply = await client.callTool({ name, arguments: args })
        assert.ok(!reply.isError, JSON.stringify(reply.content))
        return reply.structuredContent as Record<string, unknown>
      }
      return {
        click,
        get page() {
          return page
        },
        reopen,
        headers,
        transport,
        client,
        call,
      }
    }
    const a = await start()
    const b = await start()
    const goal = { title: 'Walk', repeat: 'daily', target: 3, key: 'morning-walk' }
    const blocked = await a.client.callTool({ name: 'habit_create_goal', arguments: goal })
    assert.equal(blocked.isError, true)
    assert.deepEqual(blocked.structuredContent, { error: 'approval_required' })
    assert.equal((await fetch(endpoint, { method: 'POST', headers: a.headers })).status, 404)
    assert.equal(
      (
        await fetch(endpoint, {
          method: 'POST',
          headers: { ...a.headers, 'mcp-session-id': b.transport.sessionId! },
        })
      ).status,
      404,
    )
    await a.click('Approve agent')
    await a.page.getByText('Agent connected').waitFor()
    assert.deepEqual((await a.call('habit_goals')).goals, [])
    await a.page.close()
    const queued = await a.call('habit_create_goal', goal)
    assert.deepEqual(queued, { queued: true, saved: false })
    await a.reopen()
    await a.page.getByText('Agent connected').waitFor()
    const restored = await a.call('habit_goals')
    assert.equal((restored.goals as unknown[]).length, 1)
    const saved = await a.call('habit_create_goal', goal)
    assert.deepEqual(await a.call('habit_create_goal', goal), saved)
    await a.call('habit_log', { itemId: saved.itemId, key: 'walk-am' })
    const patch = { goalId: saved.goalId, emoji: '🚶', key: 'walk-icon' }
    const updated = await a.call('habit_update_goal', patch)
    assert.deepEqual(await a.call('habit_update_goal', patch), updated)
    const scheduled = await a.call('habit_goals', { date: updated.effectiveFrom })
    assert.equal((scheduled.goals as { emoji: string }[])[0].emoji, '🚶')
    await a.click('Continue to Habit')
    await a.page.getByText('1 of 3', { exact: true }).waitFor()
    const indicator = a.page.locator('.agent-status')
    await indicator.getByText('Agent connected').click()
    await a.page.keyboard.press('Escape')
    const pill = await indicator.boundingBox()
    const nav = await a.page.getByRole('navigation', { name: 'Main' }).boundingBox()
    assert.ok(pill && nav && pill.y + pill.height <= nav.y)
    await a.click('Add one to Walk')
    await a.page.getByText('2 of 3', { exact: true }).waitFor()
    await a.page.getByRole('button', { name: 'Undo', exact: true }).waitFor()
    assert.equal(await indicator.isVisible(), false)
    await a.page.keyboard.press('Escape')
    await indicator.waitFor()
    const tasks = (await a.call('habit_due')).daily as Array<{ checkIns: number }>
    assert.equal(tasks[0].checkIns, 2)
    assert.ok(!('entries' in tasks[0]))
    await b.click('Approve agent')
    await b.page.getByText('Agent connected').waitFor()
    assert.deepEqual((await b.call('habit_goals')).goals, [])
    // Exercise the published examples through the actual HTTP tool schemas.
    const guide = await (await fetch(server.url + '/llms.txt')).text()
    const examples = guide.split('\n').filter((line) => line.startsWith('{"title":'))
    assert.ok(examples.length > 3)
    for (const example of examples) await b.call('habit_create_goal', JSON.parse(example))
    const { goals } = (await b.call('habit_goals')) as { goals: import('@habit/client').GoalRevision[] }
    assert.equal(goals.length, examples.length)
    const cardio = goals.find((g) => g.title === 'Cardio')!.items[0]
    await b.call('habit_log', {
      itemId: cardio.itemId,
      values: { [cardio.fields[0].fieldId]: 60 },
      key: 'session-1',
    })
    const { weekly } = (await b.call('habit_due')) as { weekly: import('@habit/client').Task[] }
    assert.equal(weekly.find((t) => t.itemId === cardio.itemId)!.score, 0.5)
    await b.click('Continue to Habit')
    await b.page.getByText('60 of 120 min', { exact: true }).waitFor()
    const remoteIndicator = b.page.locator('.agent-status')
    await remoteIndicator.waitFor()
    await b.transport.terminateSession()
    await remoteIndicator.waitFor({ state: 'hidden' })
    await b.click('Settings')
    await b.click('Agent access')
    await b.page.getByText(/Connection ended/).waitFor()
    await a.click('Goals')
    await a.click('Disconnect')
    await indicator.waitFor({ state: 'hidden' })
    await a.click('Settings')
    await a.click('Agent access')
    await a.page.getByText('Get pairing code').waitFor()
    await a.page.reload()
    await a.click('Agent access')
    await a.page.getByText('Get pairing code').waitFor()
    await a.click('Close')
    await a.click('Day')
    await a.page.getByText('2 of 3', { exact: true }).waitFor()

    // The approval sheet follows the session even after leaving Settings.
    await a.click('Settings')
    await a.click('Agent access')
    await a.click('Get pairing code')
    const prompt = await a.page.getByLabel('Setup prompt').inputValue()
    const authorization = /^Authorization: (Bearer [\w-]{32})$/m.exec(prompt)?.[1]
    assert.ok(authorization)
    await a.click('Close')
    await a.click('Day')
    const denied = new Client({ name: 'Unexpected client', version: '1' })
    clients.push(denied)
    const headers = { Authorization: authorization }
    await denied.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }))
    const dialog = a.page.getByRole('dialog', { name: 'Allow this agent?' })
    await dialog.getByText('Unexpected client').waitFor()
    assert.ok(await dialog.evaluate((el) => el.matches(':modal')))
    await a.click('Deny access')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await fetch(endpoint, { headers })).status, 401)
    assert.equal(
      (
        await fetch(endpoint, {
          method: 'POST',
          headers: { ...a.headers, 'mcp-session-id': a.transport.sessionId! },
        })
      ).status,
      401,
    )
  },
)

test(
  'private site reserves one sync-only peer, resumes after restart and restores an offline change',
  { timeout: 65000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'habit-site-'))
    const socket = join(dir, 'storage.sock')
    const server = await listen({ storageSocket: socket })
    const browser = await chromium.launch({
      executablePath: process.env.CHROME,
      channel: process.env.CHROME ? undefined : 'chrome',
    })
    const api = server.url + '/api/storage/'
    const status = async () => fetch(api + 'status')
    const start = async (existing = false) => {
      const proc = spawn(process.execPath, [
        'dist/main.js',
        '--dir',
        dir,
        'storage-host',
        ...(existing ? [] : ['--server', server.url]),
        '--socket',
        socket,
      ])
      let output = ''
      proc.stderr.on('data', (chunk) => (output += chunk))
      const done = once(proc, 'close')
      const stop = async () => {
        proc.kill()
        await done
      }
      t.after(stop)
      for (let i = 0; i < 100; i++) {
        if ((await status()).ok) return stop
        if (proc.exitCode !== null) break
        await delay(50)
      }
      throw new Error('Hosted peer did not start ' + output)
    }
    t.after(async () => {
      await browser.close()
      await server.close()
    })
    assert.equal((await status()).status, 503)
    const empty = spawn(process.execPath, ['dist/main.js', '--dir', dir, 'storage-host', '--socket', socket])
    let error = ''
    empty.stderr.on('data', (chunk) => (error += chunk))
    assert.equal((await once(empty, 'close'))[0], 1)
    assert.match(error, /requires an existing paired profile/)
    const stop = await start()
    const { enrollment } = await import('@habit/client')
    const owner = (await enrollment('Owner', 'edit')).public
    const body = JSON.stringify({
      accountId: crypto.randomUUID(),
      ownerId: owner.deviceId,
      signing: owner.signing,
    })
    function reserve(origin = server.url) {
      return fetch(api + 'pairings', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body,
      })
    }
    assert.equal((await reserve('https://other.example')).status, 403)
    const claims = await Promise.all([reserve(), reserve()])
    assert.deepEqual(claims.map((r) => r.status).sort(), [201, 409])
    const { token } = await claims.find((r) => r.ok)!.json()
    const cancel = (value: string) =>
      fetch(api + 'pairings/current', {
        method: 'DELETE',
        headers: { origin: server.url, 'Content-Type': 'application/json', Authorization: 'Bearer ' + value },
      })
    assert.equal((await cancel('wrong')).status, 403)
    assert.equal((await cancel(token)).status, 204)
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(10000)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await page.goto(server.url)
    await click('Start fresh')
    await click('Skip and set up manually')
    await click('Create goal')
    await page.getByLabel('Goal name').fill('Hosted walk')
    await click('Create goal')
    await click('Settings')
    await click('Storage peers')
    await click('Set up my own storage peer')
    await page.getByLabel('Setup command').waitFor()
    await click('Back')
    // An unrelated request in the rendezvous room must never be silently approved.
    await page.route(
      '**/api/storage/pairings',
      async (route) => {
        const response = await route.fetch()
        const reservation = await response.json()
        reservation.peer.deviceId = crypto.randomUUID()
        await route.fulfill({ response, json: reservation })
      },
      { times: 1 },
    )
    await click('Pair with this site')
    await page
      .getByText(/does not match the site/)
      .first()
      .waitFor()
    assert.equal((await (await status()).json()).status, 'available')
    assert.equal(await page.locator('.device-row').count(), 0)
    await click('Pair with this site')
    try {
      await page.getByText('Storage is ready').waitFor()
    } catch (error) {
      console.error(await page.getByRole('dialog').innerText())
      throw error
    }
    const { deviceId } = await (await status()).json()
    assert.ok(deviceId)
    assert.equal((await reserve()).status, 409)
    await click('View recovery key')
    const key = await page.locator('code[aria-label="Recovery key"]').innerText()
    assert.equal(await page.locator('code[aria-label="Storage peer ID"]').innerText(), deviceId)
    await click('Done')
    await page.getByRole('switch').click()
    await page.locator('input[role=switch]:not(:checked):enabled').waitFor()
    await click('Day')
    await page.context().setOffline(true)
    await click('Add one to Hosted walk')
    await page.getByText('1 of 1 · Done').waitFor()
    await page.context().setOffline(false)
    await click('Settings')
    await click('Sync now')
    await page.getByText('Synced with device').waitFor()
    await stop()
    const store = await openStore(dir)
    try {
      const { profile, peer } = store.data!.state
      assert.equal(profile.secret, undefined)
      assert.equal(profile.receiving, undefined)
      assert.ok(!JSON.stringify(peer).includes('Hosted walk'))
    } finally {
      store.close()
    }
    const finish = await start(true)
    assert.equal((await (await status()).json()).deviceId, deviceId)
    assert.equal((await reserve()).status, 409)
    await click('Storage peers')
    await click('Check connection')
    await page.getByText('Storage is ready').waitFor()
    await click('Done')
    await click('Reset Habit')
    await click('Delete local data')
    await click('Sync or restore')
    await click('Import from storage peer')
    await page.getByLabel('Storage peer ID').fill(deviceId)
    await page.getByLabel('Recovery key').fill(key)
    await click('Check backup')
    await click('Replace and restore')
    await page.getByText('1 of 1 · Done').waitFor()
    await click('Settings')
    await click('Storage peers')
    await page.getByText(/already in use/).waitFor()
    await finish()
    await rm(dir, { recursive: true, force: true })
  },
)

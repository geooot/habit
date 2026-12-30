import { mkdir, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { watch } from 'chokidar'
import { once } from 'node:events'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Telemetry } from '@habit/telemetry'
import { fileBlob } from './file.ts'
import { checkStorage, listenForPeers } from './listeners.ts'
import { openStore, privateDirectory, ProfileBusyError } from './store.ts'

const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
export async function profiles(dir?: string) {
  const base = join(homedir(), '.local', 'share')
  const root = await privateDirectory(dir ?? join(base, 'habit'))
  const folders = await privateDirectory(join(root, 'profiles'))
  const selection = fileBlob(join(root, 'active-profile'))
  const legacy = join(root, 'hosted')
  async function list() {
    const names = (await readdir(folders, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isDirectory() && valid.test(entry.name) && !['default', 'hosted'].includes(entry.name),
      )
      .map((entry) => entry.name)
      .sort()
    // Earlier Nix installations may have a second encrypted store here.
    if (
      (await readdir(root, { withFileTypes: true })).some(
        (entry) => entry.isDirectory() && entry.name === 'hosted',
      )
    )
      names.push('hosted')
    return ['default', ...names]
  }
  async function select(name?: string) {
    name ??= (await selection.read())?.toString() ?? 'default'
    if (!(await list()).includes(name))
      throw new Error('Unknown profile. Use habit profile list or habit profile create NAME.')
    return name
  }
  function path(name: string, role: 'storage' | 'cli' | 'mcp') {
    if (name === 'hosted') {
      if (role !== 'storage') throw new Error('The legacy hosted profile is storage-only.')
      return legacy
    }
    if (name === 'default') return dir !== undefined || role === 'cli' ? root : join(base, 'habit-' + role)
    return join(folders, name, role)
  }
  async function manage(args: string[]) {
    const [action, name] = args
    if (action === 'list' && args.length === 1) {
      const current = await select()
      for (const item of await list()) console.log((item === current ? '* ' : '  ') + item)
      return
    }
    if (args.length !== 2 || !name || !valid.test(name))
      throw new Error(
        'Use profile list, create NAME or switch NAME. Names allow letters, digits, underscores and hyphens, up to 64 characters.',
      )
    if (action === 'create') {
      if (['default', 'hosted'].includes(name) || (await list()).includes(name))
        throw new Error('Profile already exists or name is reserved.')
      await mkdir(join(folders, name), { mode: 0o700 })
      console.log('Created profile ' + name)
    } else if (action === 'switch') {
      await selection.write(Buffer.from(await select(name)))
      console.log('Active profile ' + name)
    } else throw new Error('Unknown profile command.')
  }
  function storageName(file: string) {
    if (basename(file) !== 'profile.blob') return
    const dir = dirname(file)
    if (dir === path('default', 'storage')) return 'default'
    if (dir === legacy) return 'hosted'
    const name = basename(dirname(dir))
    if (valid.test(name) && dir === path(name, 'storage')) return name
  }
  return { root, storageName, list, select, path, manage }
}

export async function serveAll(
  registry: Awaited<ReturnType<typeof profiles>>,
  shutdown: AbortSignal,
  telemetry?: Telemetry,
) {
  const failure = new AbortController()
  const signal = AbortSignal.any([shutdown, failure.signal])
  const running = new Map<string, Promise<void>>()

  async function serve(name: string, path: string) {
    const store = await openStore(path)
    try {
      if (!store.data) throw new Error('Missing paired profile.')
      let { server, state } = store.data
      checkStorage(state)
      console.error('Serving storage profile ' + name)
      await listenForPeers(
        server,
        () => state,
        async (next) => {
          checkStorage(next)
          await store.save({ server, state: next })
          state = next
        },
        signal,
        undefined,
        telemetry,
      )
    } finally {
      store.close()
    }
  }
  // An atomic enrollment write can arrive just before the pairing process
  // releases its lock. Retry only that profile while the lock is held.
  async function start(name: string, file: string) {
    while (!signal.aborted) {
      try {
        return await serve(name, dirname(file))
      } catch (error) {
        if (!(error instanceof ProfileBusyError)) throw error
        await delay(500, undefined, { signal })
      }
    }
  }
  function discover(file: string) {
    const name = registry.storageName(file)
    if (!name || signal.aborted || running.has(name)) return
    const task = start(name, file)
      .catch((error) => {
        if (!signal.aborted) console.error('Cannot serve profile ' + name + ': ' + error.message)
      })
      .finally(() => running.delete(name))
    running.set(name, task)
  }
  const primary = await privateDirectory(registry.path('default', 'storage'))
  const watcher = watch([...new Set([registry.root, primary])], {
    followSymlinks: false,
    depth: 3,
    ignored: (file, stat) => !!stat && !stat.isDirectory() && (!stat.isFile() || !registry.storageName(file)),
  })
  watcher
    .on('error', (error) => failure.abort(error))
    .on('add', discover)
    .on('change', discover)
  try {
    if (!signal.aborted) await once(signal, 'abort')
    failure.signal.throwIfAborted()
  } finally {
    await watcher.close()
    await Promise.all(running.values())
  }
}

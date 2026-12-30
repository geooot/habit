import { mkdir, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Telemetry } from '@habit/telemetry'
import { fileBlob } from './file.ts'
import { checkStorage, listenForPeers } from './listeners.ts'
import { openStore, privateDirectory } from './store.ts'

const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
async function enrolled(path: string) {
  try {
    return (await stat(join(path, 'profile.blob'))).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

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
  return { list, select, path, manage }
}

export async function serveAll(
  registry: Awaited<ReturnType<typeof profiles>>,
  signal: AbortSignal,
  telemetry?: Telemetry,
) {
  const running = new Map<string, Promise<void>>()
  const failed = new Set<string>()
  async function serve(name: string, path: string) {
    const store = await openStore(path)
    try {
      if (!store.data) throw new Error('Missing paired profile.')
      let { server, state } = store.data
      checkStorage(state)
      failed.delete(name)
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
  while (!signal.aborted) {
    for (const name of await registry.list()) {
      if (running.has(name)) continue
      const path = registry.path(name, 'storage')
      const task = enrolled(path)
        .then((found) => (found ? serve(name, path) : undefined))
        .catch((error) => {
          if (!failed.has(name)) console.error('Cannot serve profile ' + name + ': ' + error.message)
          failed.add(name)
        })
        .finally(() => running.delete(name))
      running.set(name, task)
    }
    await delay(2000, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error
    })
  }
  await Promise.all(running.values())
}

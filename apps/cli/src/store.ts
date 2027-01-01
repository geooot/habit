import { DatabaseSync } from 'node:sqlite'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Installation } from '@habit/client'
import { fileBlob } from './file.ts'

export type Account = { server: string; state: Installation }
export class ProfileBusyError extends Error {}
export async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const dir = await realpath(path)
  const info = await stat(dir)
  if ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
    throw new Error('Use a private profile directory owned by your user (0700).')
  return dir
}
async function snapshot(dir: string, create: boolean) {
  const keyFile = fileBlob(join(dir, 'local.key'))
  const blob = fileBlob(join(dir, 'profile.blob'))
  let secret = await keyFile.read()
  const current = await blob.read()
  if (!secret) {
    if (current) throw new Error('Missing profile key. Preserve the existing files.')
    if (!create) return
    secret = randomBytes(32)
    await keyFile.write(secret)
  }
  const key = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  const data = current
    ? (JSON.parse(
        new TextDecoder().decode(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(current.slice(0, 12)) },
            key,
            new Uint8Array(current.slice(12)),
          ),
        ),
      ) as Account)
    : undefined
  return { data, key, blob }
}
export async function readStore(path: string) {
  return (await snapshot(await privateDirectory(path), false))?.data
}
export async function openStore(path: string) {
  const dir = await privateDirectory(path)
  // Keep a write reservation on a separate, empty file. The OS releases it
  // on exit, including SIGKILL. Never unlink it or lock the replaced blob.
  const lock = new DatabaseSync(join(dir, 'profile.lock'))
  try {
    lock.exec('BEGIN IMMEDIATE')
  } catch (error) {
    lock.close()
    // SQLITE_BUSY means another CLI or storage worker owns this profile.
    if (error instanceof Error && 'errcode' in error && error.errcode === 5)
      throw new ProfileBusyError('This profile is already open.')
    throw error
  }
  try {
    const { data, key, blob } = (await snapshot(dir, true))!
    async function save(value: Account) {
      const iv = randomBytes(12)
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        Buffer.from(JSON.stringify(value)),
      )
      await blob.write(Buffer.concat([iv, Buffer.from(ciphertext)]))
    }
    return { data, save, close: () => lock.close() }
  } catch (error) {
    lock.close()
    throw error
  }
}

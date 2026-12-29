import { open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

// Keep the last good snapshot until a same-directory atomic replacement.
// The caller provisions the private directory and chooses the opaque path.
export function fileBlob(path: string) {
  return {
    async read() {
      try {
        return await readFile(path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },
    async write(bytes: Uint8Array) {
      const temp = path + '.' + crypto.randomUUID() + '.tmp'
      const file = await open(temp, 'wx', 0o600)
      try {
        try {
          await file.writeFile(bytes)
          await file.sync()
        } finally {
          await file.close()
        }
        await rename(temp, path)
      } catch (error) {
        await unlink(temp).catch(() => {})
        throw error
      }
      const directory = await open(dirname(path), 'r')
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    },
  }
}

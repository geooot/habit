import { openDB, type DBSchema } from 'idb'
import { applyOperation, createSnapshot, type Operation, type Snapshot } from '@habit/client'

interface Preview extends DBSchema {
  profile: { key: string; value: { accountId: string; timeZone: string } }
  journal: { key: number; value: Operation }
}

// Local preview only. Each operation is both the durable edit and the pending
// change. Replaying this small journal reconstructs all derived state on launch.
export async function openPreview() {
  const db = await openDB<Preview>('habit-local-preview', 1, {
    upgrade(database) {
      database.createObjectStore('profile')
      database.createObjectStore('journal')
    },
  })
  const tx = db.transaction(['profile', 'journal'], 'readwrite')
  const profiles = tx.objectStore('profile')
  let profile = await profiles.get('home')
  if (!profile) {
    profile = { accountId: crypto.randomUUID(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
    await profiles.add(profile, 'home')
  }
  const operations = await tx.objectStore('journal').getAll()
  await tx.done
  const initial = operations.reduce(applyOperation, createSnapshot(profile.accountId, profile.timeZone))
  let committed = initial
  async function save(next: Snapshot) {
    if (next === committed) return
    if (
      !next.lastOperation ||
      next.pendingCount !== committed.pendingCount + 1 ||
      next.accountId !== committed.accountId
    )
      throw new Error('This view is out of date. Reload and try again.')
    // Adding a sequence key instead of overwriting prevents a stale tab
    // from silently discarding changes made in another window.
    try {
      await db.add('journal', next.lastOperation, next.pendingCount)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'ConstraintError')
        throw new Error('Habit changed in another window. Reload to catch up.')
      throw new Error('Could not save on this device. Check available storage and try again.', {
        cause: error,
      })
    }
    committed = next
  }
  return { initial, save }
}

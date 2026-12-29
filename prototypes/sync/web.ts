import { PowerSyncDatabase, WASQLiteVFS } from '@powersync/web'
import { makeSchema, save, state, sync } from './client.ts'

const upgrade = import.meta.env.VITE_UPGRADE === 'yes'
const db = new PowerSyncDatabase({
  schema: makeSchema(upgrade), database: { dbFilename: 'habit-web.sqlite', enableMultiTabs: false, vfs: WASQLiteVFS.IDBBatchAtomicVFS }
})
const status = document.querySelector('[role=status]')!
const metrics = document.querySelector('select')!
const input = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!
input('day').value = new Date().toLocaleDateString('sv-SE')

async function refresh() {
  const snapshot = await state(db)
  const selected = metrics.value
  metrics.replaceChildren()
  for (const { id, body } of snapshot.records) {
    if (body.kind === 'metric') metrics.add(new Option(body.label, id, false, selected === id))
  }
  document.querySelector('pre')!.textContent = JSON.stringify(snapshot, null, 2)
}

async function run(action: () => Promise<unknown>, success: string) {
  const buttons = document.querySelectorAll('button')
  buttons.forEach(button => button.disabled = true)
  status.textContent = 'Working…'
  try {
    await action()
    status.textContent = success
  } catch (error) {
    status.textContent = String(error)
  } finally {
    await refresh()
    buttons.forEach(button => button.disabled = false)
  }
}

document.querySelector('#metric')!.addEventListener('submit', event => {
  event.preventDefault()
  void run(async () => {
    const { id } = await save(db, { kind: 'metric', label: input('label').value })
    metrics.add(new Option(input('label').value, id, false, true))
  }, 'Saved locally')
})
document.querySelector('#reading')!.addEventListener('submit', event => {
  event.preventDefault()
  void run(() => save(db, { kind: 'reading', metric: metrics.value, day: input('day').value,
    value: input('value').valueAsNumber, deleted: false }), 'Saved locally')
})
input('brush').onclick = () => run(() => save(db, {
  kind: 'brush', day: input('day').value, deleted: false
}), 'Saved locally')
input('undo').onclick = () => run(async () => {
  const row = (await state(db)).records.find(({ body }) =>
    body.kind === 'brush' && body.day === input('day').value && !body.deleted)
  if (!row || row.body.kind !== 'brush') throw Error('No live brush for this day')
  await save(db, { ...row.body, deleted: true }, row.id, row.version)
}, 'Saved locally')
input('sync').onclick = () => run(() => sync(db, 'web'), 'Checkpoint applied')
void run(async () => {
  await db.waitForReady()
  if (upgrade) {
    await db.getAll('SELECT note FROM records')
    document.title += ' v2'
  }
  await navigator.serviceWorker.register('/sw.js')
  await navigator.serviceWorker.ready
}, 'Offline shell ready')

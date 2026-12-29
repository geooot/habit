import { PowerSyncDatabase } from '@powersync/node'
import { makeSchema, save, state, sync } from './client.ts'

export function open(dbFilename: string) {
  return new PowerSyncDatabase({ schema: makeSchema(), database: { dbFilename, implementation: { type: 'node:sqlite' } } })
}

if (import.meta.main) {
  const [file, command, ...args] = process.argv.slice(2)
  if (!file || !command) throw Error('Expected FILE show|brush|metric|reading|sync')
  const db = open(file)
  try {
    switch (command) {
      case 'show': break
      case 'brush': await save(db, { kind: 'brush', day: args[0], deleted: false }, args[1]); break
      case 'metric': await save(db, { kind: 'metric', label: args[0] }, args[1]); break
      case 'reading': await save(db, { kind: 'reading', metric: args[0], day: args[1],
        value: Number(args[2]), deleted: false }, args[3]); break
      case 'sync': await sync(db, process.env.DEVICE ?? 'cli'); break
      default: throw Error('Unknown command')
    }
    console.log(JSON.stringify(await state(db)))
  } finally {
    await db.close()
  }
}

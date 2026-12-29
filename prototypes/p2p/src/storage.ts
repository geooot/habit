import { DatabaseSync } from 'node:sqlite'
import * as Y from 'yjs'
import { exchange, type Link } from './sync.ts'

// Single-account fixture. No membership, key material or domain imports.
export function openStorage(file: string) {
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE IF NOT EXISTS replica (id INTEGER PRIMARY KEY, state BLOB NOT NULL)')
  const doc = new Y.Doc()
  const row = db.prepare('SELECT state FROM replica WHERE id=1').get()
  if (row) Y.applyUpdate(doc, row.state as Uint8Array)
  const write = db.prepare('INSERT OR REPLACE INTO replica VALUES (1,?)')
  return {
    sync: (link: Link) =>
      exchange(doc, link, () => {
        write.run(Y.encodeStateAsUpdate(doc))
      }),
    close() {
      doc.destroy()
      db.close()
    },
  }
}

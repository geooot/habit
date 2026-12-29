import { once } from 'node:events'
import { connect } from '../src/channel.ts'
import { openReplica } from '../src/blob.ts'
import { fileBlob } from '../src/file.ts'
import { exchange } from '../src/sync.ts'
import { installRTC } from './node-rtc.ts'

// Same device records and exchange function as an interactive client.
// This process receives no application private keys or group material.
const [request] = await once(process, 'message')
const uninstall = installRTC()
const replica = await openReplica(request.local, fileBlob(request.file))
const pc = new RTCPeerConnection({ iceServers: [] })
try {
  await exchange(replica, request.remote, await connect(pc, request.url, false))
} finally {
  pc.close()
  replica.doc.destroy()
  uninstall()
  process.disconnect()
}

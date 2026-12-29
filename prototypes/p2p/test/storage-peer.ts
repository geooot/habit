import { once } from 'node:events'
import { connect } from '../src/channel.ts'
import { openStorage } from '../src/storage.ts'
import { installRTC } from './node-rtc.ts'

// Start with a separate heap and only a database path and signaling URL.
// No application identity or group material is passed to this process.
const [request] = await once(process, 'message')
const uninstall = installRTC()
const peer = openStorage(request.file)
const pc = new RTCPeerConnection({ iceServers: [] })
try {
  await peer.sync(await connect(pc, request.url, false))
} finally {
  pc.close()
  peer.close()
  uninstall()
  process.disconnect()
}

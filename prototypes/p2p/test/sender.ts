import { ownerDevice, guestDevice, syncDevice } from './devices.ts'
import { fixture } from './fixture.ts'
import { installRTC } from './node-rtc.ts'
import { once } from 'node:events'

const uninstall = installRTC()
const sender = await fixture(guestDevice)
process.send!(sender.contact)
const [request] = await once(process, 'message')
await sender.sync(request.direct, false, ownerDevice, request.owner)
sender.close()
const id = await sender.log()
const { ack } = await sender.sync(request.store, true, syncDevice)
if (ack !== 'stored') throw new Error('Storage failed')
sender.close()
process.send!({ id })
process.disconnect()
uninstall()

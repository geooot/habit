import { installPolyfill } from 'werift/polyfill/dom'

export function installRTC() {
  return installPolyfill({
    mediaRegister: [],
    peerConnectionConfig: {
      iceServers: [],
      iceUseDefaultStunServer: false,
      iceAdditionalHostAddresses: ['127.0.0.1'],
    },
  })
}

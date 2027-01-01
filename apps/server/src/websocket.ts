import type { Telemetry, RelayChannel } from '@habit/telemetry'
import type { WebSocket } from 'ws'

export function websocketTraffic(telemetry: Telemetry | undefined, channel: RelayChannel) {
  const metrics = telemetry?.websocket(channel)
  return {
    open(ws: WebSocket) {
      telemetry?.upgrade(101)
      if (!metrics) return
      metrics.connections(1)
      ws.once('close', () => metrics.connections(-1))
      ws.on('error', () => metrics.error('socket'))
      ws.on('message', (data) => {
        const bytes = Array.isArray(data)
          ? data.reduce((n, chunk) => n + chunk.byteLength, 0)
          : data.byteLength
        metrics.message('inbound', bytes)
      })
    },
    send(ws: WebSocket, payload: string) {
      if (!metrics) return ws.send(payload)
      const bytes = Buffer.byteLength(payload)
      ws.send(payload, (error) => {
        if (error) metrics.error('delivery')
        else metrics.message('outbound', bytes)
      })
    },
    invalid() {
      metrics?.error('protocol')
    },
  }
}

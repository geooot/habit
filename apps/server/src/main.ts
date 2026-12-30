import { startTelemetry } from '@habit/telemetry'
import { listen } from './server.ts'

const telemetry = await startTelemetry('habit-server')
const service = await listen({
  telemetry,
  host: process.env.HOST,
  storageSocket: process.env.HABIT_STORAGE_SOCKET,
  port: Number(process.env.PORT ?? 8787),
  origin: process.env.ORIGIN,
})
console.log('Habit listening on', service.url)
if (telemetry) {
  async function stop() {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    const deadline = setTimeout(() => process.exit(1), 10000)
    try {
      await service.close()
      await telemetry?.shutdown()
    } finally {
      clearTimeout(deadline)
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

import { listen } from './server.ts'

const service = await listen({
  host: process.env.HOST,
  storageSocket: process.env.HABIT_STORAGE_SOCKET,
  port: Number(process.env.PORT ?? 8787),
  origin: process.env.ORIGIN,
})
console.log('Habit listening on', service.url)

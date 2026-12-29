import type { Channel } from './transport.ts'

// Two peers independently choose opposite WebRTC roles in a room unique
// to this pair. A waiting browser never takes the CLI's one-shot listen slot.
export async function liveRoom(account: string, local: string, remote: string) {
  const key = JSON.stringify(['habit-live-v1', account, ...[local, remote].sort()])
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function liveChannel(link: Channel): Channel {
  return {
    ...link,
    async receive() {
      for (;;) {
        const frame = await link.receive()
        if (frame !== '!ping') return frame
      }
    },
  }
}

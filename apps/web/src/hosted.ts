import { member, sameSigningKey, type HostedReservation, type Profile, type Review } from '@habit/client'

export type SiteStorage =
  | { status: 'available' | 'busy' | 'disabled' | 'unavailable' }
  | { status: 'paired'; deviceId: string }
export async function storageStatus(signal: AbortSignal): Promise<SiteStorage> {
  try {
    const result = await fetch('/api/storage/status', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      cache: 'no-store',
    })
    if (result.status === 404) return { status: 'disabled' }
    if (result.ok) {
      const data = await result.json()
      if (
        data.status === 'available' ||
        data.status === 'busy' ||
        (data.status === 'paired' && typeof data.deviceId === 'string')
      )
        return data
    }
  } catch {
    // Manual setup remains usable without discovery.
  }
  return { status: 'unavailable' }
}

export async function reserveStorage(profile: Profile, signal: AbortSignal) {
  if (profile.ownerId !== profile.deviceId) throw new Error('Pair storage on the owner device.')
  const response = await fetch('/api/storage/pairings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    body: JSON.stringify({
      accountId: profile.accountId,
      ownerId: profile.deviceId,
      signing: member(profile).signing,
    }),
  })
  if (response.status === 409) throw new Error('This site’s storage peer is already in use.')
  if (!response.ok) throw new Error('Could not start storage pairing. Try again later.')
  const reservation: HostedReservation = await response.json()
  const review: Review = async ({ keys, access }) => {
    if (
      access !== 'sync' ||
      keys.receiving ||
      keys.deviceId !== reservation.peer.deviceId ||
      !sameSigningKey(keys.signing, reservation.peer.signing)
    ) {
      throw new Error('This device does not match the site’s storage peer.')
    }
    return true
  }
  return {
    deviceId: reservation.peer.deviceId,
    code: reservation.code,
    review,
    async cancel() {
      await fetch('/api/storage/pairings/current', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + reservation.token },
        signal: AbortSignal.timeout(3000),
        keepalive: true,
      }).catch(() => {})
    },
  }
}

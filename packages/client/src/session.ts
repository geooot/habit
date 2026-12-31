import { newRecoveryKey } from './sealed.ts'
import type { Operation } from './index.ts'
import {
  PeerJournal,
  acceptedHistory,
  addLocals,
  emptyPeer,
  exchange,
  upgradePeer,
  type PeerState,
} from './peer.ts'
import { approve, authenticate, createOwner, join, revoke, type Enrollment, type Review } from './pairing.ts'
import type { Profile } from './protocol.ts'
import type { Channel } from './transport.ts'

export type Installation = {
  profile: Profile
  peer: PeerState
  pending: string[]
  automatic: boolean
  lastSync?: string
  peerSync?: Record<string, string>
  mailbox?: {
    revision: number
    queuedAt?: string
    waiting: string[]
    // The old snapshot protocol kept one generation for all destinations.
    sent?: string
    outgoing?: Record<string, { nonce: string; vector: string }>
    posting?: { recipient: string; nonce: string; vector: string }
  }
}
export type Persist = (value: Installation) => Promise<void>

export async function initialize(
  accountId: string,
  timeZone: string,
  operations: Operation[],
  label: string,
  recoveryKey = newRecoveryKey(),
): Promise<Installation> {
  const profile = await createOwner(accountId, timeZone, label, recoveryKey)
  return {
    profile,
    peer: await addLocals(emptyPeer(), profile, operations),
    pending: operations.map((op) => op.id),
    automatic: true,
  }
}

export async function removeDevice(state: Installation, id: string) {
  const profile = await revoke(state.profile, id, await acceptedHistory(state.peer, state.profile))
  return { ...state, profile, peer: await upgradePeer(state.peer, profile) }
}

export async function synchronize(
  state: Installation,
  link: Channel,
  persist: Persist,
  target?: string,
  expectedPeer?: string,
  journal = new PeerJournal(),
) {
  const { profile, remote } = await authenticate(link, state.profile, target, expectedPeer)
  if (profile !== state.profile) {
    state = { ...state, profile, peer: await upgradePeer(state.peer, profile) }
    await persist(state)
  }
  const peer = await exchange(
    state.peer,
    profile,
    remote,
    link,
    async (next) => {
      if (next.update !== state.peer.update) await persist({ ...state, peer: next })
    },
    journal,
  )
  const lastSync = new Date().toISOString()
  const synced = {
    ...state,
    profile,
    peer: peer.update === state.peer.update ? state.peer : peer,
    pending: [],
    lastSync,
    peerSync: { ...state.peerSync, [remote.deviceId]: lastSync },
  }
  await persist(synced)
  return synced
}

export async function sponsor(
  state: Installation,
  link: Channel,
  review: Review,
  save: Persist,
  code?: string,
) {
  const profile = await approve(link, state.profile, review, (profile) => save({ ...state, profile }), code)
  return { ...state, profile }
}
export async function enroll(keys: Enrollment, link: Channel, review: Review, save: Persist, code?: string) {
  const profile = await join(
    link,
    keys,
    review,
    (profile) => save({ profile, peer: emptyPeer(), pending: [], automatic: true }),
    code,
  )
  const state = { profile, peer: emptyPeer(), pending: [], automatic: true }
  return state
}

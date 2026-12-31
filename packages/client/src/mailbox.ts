import { requireCapability } from '@habit/domain'
import { missingUpdates, peerVector, receiveUpdate } from './delta.ts'
import { member, refresh, sign } from './pairing.ts'
import { digest, mailboxId, mailType, maxUpdate, maxVector, readMail, type Inbox, type Mail } from './mail.ts'
import { upgradePeer } from './peer.ts'
import type { Installation, Persist } from './session.ts'
import { serverOrigin } from './transport.ts'

export function deliveryStatus(state: Installation) {
  const { profile, mailbox } = state
  return {
    pending: state.pending.length,
    queued: mailbox?.waiting.length ?? 0,
    awaitingOwner: !!profile.ownerId && !!mailbox?.waiting.includes(profile.ownerId),
    queuedAt: mailbox?.queuedAt,
    lastSync: state.lastSync,
    lastOwnerSync: profile.ownerId ? state.peerSync?.[profile.ownerId] : undefined,
    expiresAt: member(profile).device.expiresAt,
  }
}

// Confirmed coverage comes from a recipient's signed vector. Queued coverage
// is safe to use only while the relay still holds that exact FIFO tail.
export async function syncMailbox(
  server: string,
  initial: Installation,
  persist: Persist,
  signal: AbortSignal,
  probe?: string,
) {
  const url = new URL('/mailbox', serverOrigin(server))
  const box = await mailboxId(member(initial.profile, initial.profile.ownerId).signing)
  const device = initial.profile.deviceId
  let state = initial
  let includeDirectory = false
  let retries = 0
  const save = async (next: Installation) => {
    signal.throwIfAborted()
    await persist(next)
    state = next
  }

  async function request(
    ack?: Mail['ack'],
    prepare = false,
    send?: { recipient: string; previous?: string; update: string; vector: string },
  ) {
    const { profile, peer } = state
    requireCapability(member(profile).device, profile.accountId, 'sync')
    const revision = profile.revision!
    const vector = prepare || ack ? peerVector(peer) : undefined
    if (vector && vector.length > maxVector) throw new Error('Journal vector exceeds mailbox limit.')
    if (send && send.update.length > maxUpdate) throw new Error('Journal delta exceeds mailbox limit.')
    const mail: Mail = {
      protocol: 2,
      box,
      device,
      revision,
      nonce: crypto.randomUUID(),
      at: Date.now(),
      vector: vector ? await digest(vector) : undefined,
      prepare,
      ack,
      post: send
        ? { hash: await digest(send.update), recipient: send.recipient, previous: send.previous }
        : undefined,
    }
    const proof = await sign(profile.signing, mailType, mail)
    // A timeout can hide a successful commit. Remember which operations this
    // nonce covers before the request leaves the device.
    if (send) {
      await save({
        ...state,
        mailbox: {
          revision: 0,
          waiting: [],
          ...state.mailbox,
          posting: { recipient: send.recipient, nonce: mail.nonce, vector: send.vector },
        },
      })
    }
    const response = await fetch(url, {
      method: 'POST',
      signal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        box,
        device,
        revision,
        proof,
        vector,
        update: send?.update,
        directory: includeDirectory || state.mailbox?.revision !== revision ? profile.directory : undefined,
      }),
    })
    if (response.status === 428 && !includeDirectory) {
      includeDirectory = true
      return
    }
    // A recipient may have collected the previous tail during this round.
    if (response.status === 409 && send && retries++ < 3) return
    if (response.status === 403)
      throw new Error('Mailbox access denied. Check membership, expiry and the device clock.')
    if (response.status === 426) throw new Error('Update Habit to use this mailbox.')
    if (response.status === 507) throw new Error('Mailbox full. Changes remain on this device.')
    if (!response.ok) throw new Error('Mailbox unavailable. Try syncing again.')
    const result: Inbox = await response.json()
    if (result.directory) {
      const next = await refresh(profile, result.directory)
      if (next === profile) throw new Error('Stale mailbox directory')
      await save({ ...state, profile: next, peer: await upgradePeer(state.peer, next) })
      return
    }
    if (!result.tails) throw new Error('Update the Habit server to support incremental sync.')
    if (send && result.tails[send.recipient] !== mail.nonce)
      throw new Error('Missing mailbox acknowledgement')
    return result
  }

  let ack: Mail['ack']
  let repair = false
  // Drain first. A newly paired device learns the owner's journal here, so
  // its first write can immediately use the same delta path as any later one.
  for (let round = 0; round < 8194; round++) {
    const { profile, mailbox } = state
    const revision = profile.revision!
    const prepare =
      !!probe || repair || !!state.pending.length || !mailbox?.outgoing || mailbox.revision !== revision
    const result = await request(ack, prepare)
    if (!result) continue
    ack = undefined
    const now = new Date().toISOString()
    const packet = result.packet
    if (packet) {
      const sender = member(profile, packet.sender)
      requireCapability(sender.device, profile.accountId, 'sync')
      const signed = await readMail(sender.signing, box, packet.sender, packet.proof)
      if (
        packet.sender === device ||
        signed.revision > revision ||
        !signed.post ||
        (signed.protocol === 2 && signed.post.recipient !== device) ||
        packet.update.length > maxUpdate ||
        signed.post.hash !== (await digest(packet.update))
      )
        throw new Error('Invalid mailbox message')
      const peer = receiveUpdate(state.peer, profile.accountId, packet.update)
      await save({ ...state, peer, lastSync: now, peerSync: { ...state.peerSync, [packet.sender]: now } })
      ack = { sender: packet.sender, nonce: signed.nonce }
      continue
    }

    const recipients = profile.members
      .filter(
        ({ device: d }) =>
          d.deviceId !== device && !d.revokedAt && (!d.expiresAt || Date.parse(d.expiresAt) > Date.now()),
      )
      .map((m) => m.device.deviceId)
    const outgoing = { ...mailbox?.outgoing }
    const posting = mailbox?.posting
    if (posting && result.tails[posting.recipient] === posting.nonce)
      outgoing[posting.recipient] = { nonce: posting.nonce, vector: posting.vector }
    const peerSync = { ...state.peerSync }
    let received = false
    const missing = new Set<string>()
    for (const id of mailbox?.waiting ?? []) {
      const nonce = outgoing[id]?.nonce ?? mailbox?.sent
      if (!recipients.includes(id)) {
        delete outgoing[id]
        continue
      }
      if (nonce && nonce === result.tails[id]) {
        // Migrated snapshot deliveries have no local vector. Keep tracking
        // their receipts without inferring what the old snapshot contained.
        outgoing[id] ??= { nonce, vector: '' }
        continue
      }
      const receipt = result.receipts.find((r) => r.device === id)
      if (receipt) {
        const signed = await readMail(member(profile, id).signing, box, id, receipt.proof)
        if (nonce && signed.ack?.sender === device && signed.ack.nonce === nonce) {
          delete outgoing[id]
          peerSync[id] = now
          received = true
          continue
        }
      }
      missing.add(id)
    }
    if (missing.size && !prepare) {
      repair = true
      continue
    }

    let queuedAt = mailbox?.queuedAt
    if (prepare && recipients.length) {
      if (!result.vectors) throw new Error('Missing mailbox vectors')
      const vector = peerVector(state.peer)
      let restart = false
      for (const id of recipients) {
        // A newly enrolled device only needs to collect its seed. Existing
        // members reconcile directory changes, including re-encrypted edits.
        const reconcile = mailbox?.revision !== revision && (mailbox || device === profile.ownerId)
        if (!state.pending.length && !reconcile && id !== probe && !missing.has(id)) continue
        const advertised = result.vectors.find((v) => v.device === id)
        if (advertised) {
          const signed = await readMail(member(profile, id).signing, box, id, advertised.proof)
          if (
            signed.revision > revision ||
            advertised.vector.length > maxVector ||
            signed.vector !== (await digest(advertised.vector))
          )
            throw new Error('Invalid journal vector')
        }
        const previous = result.tails[id]
        const queued = previous && previous === outgoing[id]?.nonce ? outgoing[id].vector : undefined
        const update = missingUpdates(state.peer, advertised?.vector, queued)
        // A manual backup check still requires a fresh signed receipt even
        // when both devices already have every operation.
        if (!update && id !== probe && !missing.has(id)) continue
        const posted = await request(undefined, false, { recipient: id, previous, update, vector })
        if (!posted) {
          restart = true
          break
        }
        outgoing[id] = { nonce: posted.tails[id], vector }
        queuedAt = new Date().toISOString()
        // Persist each successful destination independently. A partial
        // upload keeps pending IDs until all active inboxes are covered.
        await save({
          ...state,
          mailbox: {
            revision: mailbox?.revision ?? 0,
            queuedAt,
            waiting: Object.keys(outgoing),
            outgoing: { ...outgoing },
          },
        })
        if (id === probe) probe = undefined
      }
      if (restart) {
        repair = true
        continue
      }
    }
    if (
      prepare ||
      posting ||
      received ||
      (mailbox && mailbox.waiting.length !== Object.keys(outgoing).length)
    ) {
      await save({
        ...state,
        pending: recipients.length ? [] : state.pending,
        peerSync,
        lastSync: received ? now : state.lastSync,
        mailbox: { revision, queuedAt, waiting: Object.keys(outgoing), outgoing },
      })
    }
    return state
  }
  throw new Error('Mailbox changed during sync. Try again.')
}

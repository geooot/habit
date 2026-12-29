import { requireCapability, type Device } from '@habit/domain'
import { applyOperation, createSnapshot, type Operation } from './index.ts'
import type { Link, Profile } from './protocol.ts'
import { merge, messages, openPeer, savePeer, type PeerState } from './delta.ts'
import {
  authorize,
  changes,
  content,
  member,
  readJournal,
  writer,
  type Authored,
  type Proposal,
  type Resolution,
} from './journal.ts'
import { canonical, record, decision, reviewItem, type ReviewItem } from './review.ts'

export { emptyPeer, type PeerState } from './delta.ts'
export type { ReviewItem } from './review.ts'

function replay(profile: Profile, events: Authored[]) {
  const { timeZone } = content(profile)
  let snapshot = createSnapshot(profile.accountId, timeZone)
  const heads = new Set<string>()
  const versions = new Map<string, string>()
  const byId = new Map<string, Authored>()
  const proposals = new Map<string, Operation[]>()
  const operations: Operation[] = []
  const touched = new Set<string>()
  const sources = new Map<string, string>()

  for (const event of events) {
    const { operation } = event
    const previous = byId.get(operation.id)
    if (
      previous &&
      (canonical(previous.operation) !== canonical(operation) ||
        canonical(previous.resolution) !== canonical(event.resolution))
    ) {
      const candidates = proposals.get(operation.id) ?? [previous.operation]
      if (
        candidates.length === 1 ||
        !candidates.some((candidate) => canonical(candidate) === canonical(operation))
      )
        candidates.push(operation)
      proposals.set(operation.id, candidates)
    }
    if (!previous || canonical(event) < canonical(previous)) byId.set(operation.id, event)
  }

  for (const list of proposals.values()) list.sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1))
  const collisions = new Set(proposals.keys())
  const pending = new Set(byId.keys())
  function inspect(id: string, author: string) {
    const candidates = proposals.get(id)
    if (!candidates) throw new Error('Review already resolved')
    const actor = member(profile, author)
    // Historical authors were authorized at the verified epoch cutoff.
    return reviewItem(
      snapshot,
      versions,
      candidates,
      { ...actor, device: { ...actor.device, revokedAt: undefined } },
      pending.has(id) && !collisions.has(id),
    )
  }

  // Compare record versions even when an edit happens to restore an earlier
  // value. A batch either advances all affected versions or none of them.
  function before(operation: Operation) {
    return changes(operation).map((change) => versions.get(record(change)) ?? null)
  }
  function accept({ author, operation, before: expected, resolution }: Authored) {
    if (canonical(before(operation)) !== canonical(expected)) throw new Error('Stale version')
    if (resolution) {
      const expectedChange = decision(inspect(resolution.id, author), resolution)
      if (canonical(expectedChange) !== canonical(operation.change)) throw new Error('Wrong review payload')
      if (resolution.action === 'keep') {
        proposals.delete(resolution.id)
        return
      }
    }
    const importing = member(profile, author).device.capabilities.includes('import')
    const bindings = new Map<string, string>()
    const edits: string[] = []
    for (const change of changes(operation)) {
      if (change.kind !== 'correct' && change.kind !== 'log') continue
      const { entryId, origin } = change.entry
      if (!origin) continue
      const source = JSON.stringify([origin.sourceId, origin.externalKey])
      const existing = bindings.get(source) ?? sources.get(source)
      if (existing && existing !== entryId) throw new Error('Source observation already recorded')
      if (importing && touched.has(entryId)) throw new Error('Source observation edited manually')
      if (!importing) edits.push(entryId)
      bindings.set(source, entryId)
    }
    snapshot = applyOperation(snapshot, operation)
    for (const [source, id] of bindings) sources.set(source, id)
    for (const id of edits) touched.add(id)
    for (const change of changes(operation)) versions.set(record(change), operation.id)
    if (resolution) proposals.delete(resolution.id)
    operations.push(operation)
  }

  // Walk the dependency graph. Only concurrently eligible proposals compete
  // on ID. A missing dependency or cycle stays reviewable until the next merge.
  const children = new Map<string, string[]>()
  const remaining = new Map<string, number>()
  const ready: string[] = []
  for (const [id, event] of byId) {
    if (proposals.has(id)) continue
    if (!event.parents.length) ready.push(id)
    remaining.set(id, event.parents.length)
    for (const parent of event.parents) {
      const list = children.get(parent) ?? []
      list.push(id)
      children.set(parent, list)
    }
  }
  ready.sort().reverse()
  while (ready.length) {
    const id = ready.pop()!
    const event = byId.get(id)!
    pending.delete(id)
    try {
      accept(event)
    } catch {
      if (!event.resolution || (event.resolution.action === 'retry' && !proposals.has(event.resolution.id)))
        proposals.set(id, [event.operation])
    }
    for (const parent of event.parents) heads.delete(parent)
    heads.add(id)
    const dependents = children.get(id)
    if (dependents) {
      for (const child of dependents) {
        const left = remaining.get(child)! - 1
        remaining.set(child, left)
        if (!left) ready.push(child)
      }
      ready.sort().reverse()
    }
  }
  for (const id of pending) {
    if (!collisions.has(id)) proposals.set(id, [byId.get(id)!.operation])
  }

  function append(operation: Operation, resolution?: Resolution): Proposal | undefined {
    const previous = byId.get(operation.id)
    if (previous) {
      if (
        canonical(resolution) !== canonical(previous.resolution) ||
        proposals.has(operation.id) ||
        canonical(operation) !== canonical(previous.operation)
      )
        throw new Error('Operation ID already in use')
      return
    }
    const proposal = { operation, resolution, parents: [...heads].sort(), before: before(operation) }
    const authored = { ...proposal, author: profile.deviceId }
    accept(authored)
    heads.clear()
    heads.add(operation.id)
    byId.set(operation.id, authored)
    return proposal
  }
  const review = [...proposals.keys()].sort()
  return {
    append,
    resolve(resolution: Resolution, id: string) {
      const previous = byId.get(id)
      if (
        previous &&
        canonical(previous.resolution) === canonical(resolution) &&
        previous.author === profile.deviceId
      )
        return
      const change = decision(inspect(resolution.id, profile.deviceId), resolution)
      return append({ id, change }, resolution)
    },
    result: {
      snapshot: { ...snapshot, pendingCount: 0 },
      operations,
      review,
      proposals: review.flatMap((id) => proposals.get(id)!),
      reviews: review.map((id) => inspect(id, profile.deviceId).item),
    },
  }
}

export async function projectPeer(state: PeerState, profile: Profile) {
  const doc = openPeer(state, profile.accountId)
  const { verified, unreadable } = await readJournal(messages(doc).toArray(), profile)
  return { ...replay(profile, verified).result, unreadable }
}

export async function resolveReview(
  state: PeerState,
  profile: Profile,
  item: ReviewItem,
  action: Resolution['action'],
  id: string,
): Promise<PeerState> {
  const doc = openPeer(await upgradePeer(state, profile), profile.accountId)
  const { verified } = await readJournal(messages(doc).toArray(), profile)
  const proposal = replay(profile, verified).resolve({ id: item.id, version: item.version, action }, id)
  if (proposal) {
    const sign = await writer(profile)
    messages(doc).push([await sign(proposal)])
  }
  return savePeer(doc, profile.accountId)
}

export async function acceptedHistory(state: PeerState, profile: Profile): Promise<string[]> {
  const doc = openPeer(state, profile.accountId)
  return (await readJournal(messages(doc).toArray(), profile)).accepted
}

// A surviving installation can reauthorize only its own uncheckpointed work.
// Preserve causal predecessors and record versions across re-encryption.
export async function upgradePeer(state: PeerState, profile: Profile): Promise<PeerState> {
  if (!profile.history?.length) return state
  const doc = openPeer(state, profile.accountId)
  const { verified, outstanding, excluded } = await readJournal(messages(doc).toArray(), profile, true)
  if (!outstanding.length) return state
  const seen = new Set(verified.map(canonical))
  const sign = await writer(profile)
  for (const event of outstanding) {
    // Skip excluded dependencies without treating their writes as accepted.
    // A correction depending on a revoked write still fails its version check.
    const edges = new Set(event.parents)
    for (const id of edges) {
      for (const parent of excluded.get(id) ?? []) edges.add(parent)
    }
    const parents = [...edges].filter((id) => !excluded.has(id)).sort()
    const key = canonical({ ...event, parents })
    if (seen.has(key)) continue
    const { operation, before, resolution } = event
    messages(doc).push([await sign({ operation, parents, before, resolution })])
    seen.add(key)
  }
  return savePeer(doc, profile.accountId)
}

export async function addLocals(
  state: PeerState,
  profile: Profile,
  operations: readonly Operation[],
): Promise<PeerState> {
  const { local } = content(profile)
  const doc = openPeer(await upgradePeer(state, profile), profile.accountId)
  const { verified } = await readJournal(messages(doc).toArray(), profile)
  const { append } = replay(profile, verified)
  const sign = await writer(profile)
  for (const operation of operations) {
    authorize(local, profile.accountId, operation)
    const proposal = append(operation)
    if (proposal) messages(doc).push([await sign(proposal)])
  }
  return savePeer(doc, profile.accountId)
}

export function addLocal(state: PeerState, profile: Profile, operation: Operation): Promise<PeerState> {
  return addLocals(state, profile, [operation])
}

// The transport has already authenticated the channel against pinned keys.
// Check the current local membership before sending even a state vector.
export async function exchange(
  state: PeerState,
  profile: Profile,
  remote: Device,
  link: Link,
  commit: (state: PeerState) => Promise<void>,
): Promise<PeerState> {
  requireCapability(member(profile, profile.deviceId).device, profile.accountId, 'sync')
  requireCapability(remote, profile.accountId, 'sync')
  requireCapability(member(profile, remote.deviceId).device, profile.accountId, 'sync')
  if (remote.deviceId === profile.deviceId) throw new Error('Cannot sync to self')
  const doc = openPeer(await upgradePeer(state, profile), profile.accountId)
  await merge(doc, link)
  const next = savePeer(doc, profile.accountId)
  await commit(next)
  link.send('stored')
  if ((await link.receive()) !== 'stored') throw new Error('Missing durable acknowledgement')
  return next
}

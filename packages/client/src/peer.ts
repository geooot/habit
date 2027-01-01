import { requireCapability, revisionAt, type Device, type Entry } from '@habit/domain'
import { applyOperation, createSnapshot, type Snapshot, type Operation } from './index.ts'
import type { Link, Profile } from './protocol.ts'
import {
  applyTail,
  checkpointTail,
  restorePeer,
  appendPeer,
  checkpoint,
  merge,
  messages,
  openPeer,
  savePeer,
  type PeerState,
} from './delta.ts'
import {
  authorize,
  changes,
  content,
  member,
  readJournal,
  writer,
  type Authored,
  type Proposal,
} from './journal.ts'
import { canonical, record, legacyDecision } from './records.ts'
import { replayOrder } from './order.ts'

export { emptyPeer, peerDelta, restorePeer, type PeerState } from './delta.ts'

// Domain records are already frozen. Protect shared journal operations too.
function freezeRecord(value: object) {
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') freezeRecord(child)
  }
  Object.freeze(value)
}

type Projection = {
  snapshot: Snapshot
  heads: string[]
  versions: [string, string][]
  touched: string[]
  sources: [string, string][]
  accepted: string[]
  pending: string[]
  proposals: [string, Operation[]][]
}

// Scheduled edits can displace readings without splitting a revision.
// Keep those readings visible, but leave ordinary same-rule conflicts alone.
function unmatchedReadings(snapshot: Snapshot, proposals: Map<string, Operation[]>): Entry[] {
  if (!proposals.size) return []
  const rejected = [...proposals.values()].flat().flatMap(changes)
  const disputed = new Set(Object.values(snapshot.splitFrom ?? {}))
  // Competing in-place edits reuse the same revision ID for different layouts.
  for (const change of rejected) {
    if (change.kind === 'edit' && change.replace) disputed.add(change.previousId)
  }
  const unmatched: Entry[] = []
  for (const change of rejected) {
    if (change.kind !== 'log') continue
    const { entry } = change
    if (
      snapshot.entries.some((e) => e.entryId === entry.entryId) ||
      snapshot.retractedIds.includes(entry.entryId)
    )
      continue
    const timeline = snapshot.revisions.filter((r) => r.goalId === entry.goalId)
    if (!timeline.length) continue
    let active
    try {
      active = revisionAt(timeline, entry.activityDate)
    } catch {
      // A rejected log with an invalid date must not block journal replay.
      continue
    }
    if (active?.revisionId !== entry.revisionId || disputed.has(entry.revisionId))
      unmatched.push(structuredClone(entry))
  }
  return unmatched
}

function replay(profile: Profile, events: Authored[], saved?: Projection) {
  const { timeZone } = content(profile)
  let snapshot = saved?.snapshot ?? createSnapshot(profile.accountId, timeZone)
  if (saved) freezeRecord(snapshot)
  const heads = new Set(saved?.heads)
  const versions = new Map(saved?.versions)
  const byId = new Map<string, Authored>()
  const proposals = new Map<string, Operation[]>()
  const operations: Operation[] = []
  const touched = new Set(saved?.touched)
  const sources = new Map(saved?.sources)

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
  const pending = new Set(saved?.pending ?? byId.keys())
  if (saved) {
    proposals.clear()
    for (const [id, candidates] of saved.proposals) proposals.set(id, candidates)
    for (const id of saved.accepted) {
      const { operation } = byId.get(id)!
      freezeRecord(operation)
      operations.push(operation)
    }
  }
  // Compare record versions even when an edit happens to restore an earlier
  // value. A batch either advances all affected versions or none of them.
  function before(operation: Operation) {
    return changes(operation).map((change) => versions.get(record(change)) ?? null)
  }
  function accept({ author, operation, before: expected, resolution }: Authored) {
    if (canonical(before(operation)) !== canonical(expected)) throw new Error('Stale version')
    if (resolution) {
      const candidates = proposals.get(resolution.id)
      if (!candidates || (pending.has(resolution.id) && !collisions.has(resolution.id)))
        throw new Error('Missing legacy proposal')
      const actor = member(profile, author)
      // Historical authors were authorized at the verified epoch cutoff.
      const expectedChange = legacyDecision(
        snapshot,
        versions,
        candidates,
        {
          ...actor,
          device: { ...actor.device, revokedAt: undefined },
        },
        resolution,
      )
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
    freezeRecord(operation)
    operations.push(operation)
  }

  const eventsToApply = saved ? [] : [...byId.values()].filter((event) => !collisions.has(event.operation.id))
  for (const event of replayOrder(eventsToApply, profile.ownerId)) {
    const id = event.operation.id
    pending.delete(id)
    try {
      accept(event)
    } catch {
      if (!event.resolution || (event.resolution.action === 'retry' && !proposals.has(event.resolution.id)))
        proposals.set(id, [event.operation])
    }
    for (const parent of event.parents) heads.delete(parent)
    heads.add(id)
  }

  function append(operation: Operation): Proposal | undefined {
    const previous = byId.get(operation.id)
    if (previous) {
      if (
        previous.resolution ||
        pending.has(operation.id) ||
        proposals.has(operation.id) ||
        canonical(operation) !== canonical(previous.operation)
      )
        throw new Error('Operation ID already in use')
      return
    }
    const proposal = {
      operation,
      editedAt: Date.now(),
      parents: [...heads].sort(),
      before: before(operation),
    }
    const authored = { ...proposal, author: profile.deviceId }
    accept(authored)
    heads.clear()
    heads.add(operation.id)
    byId.set(operation.id, authored)
    return proposal
  }
  return {
    append,
    checkpoint(): Projection {
      return {
        snapshot,
        heads: [...heads],
        versions: [...versions],
        touched: [...touched],
        sources: [...sources],
        accepted: operations.map((op) => op.id),
        pending: [...pending],
        proposals: [...proposals],
      }
    },
    extend(tail: Authored[]) {
      // An older branch, duplicate ID or unresolved proposal can change a
      // previous winner. Only a chain descending from every head is safe.
      for (const event of tail) {
        const id = event.operation.id
        if (
          pending.size ||
          proposals.size ||
          byId.has(id) ||
          event.resolution ||
          canonical(event.parents) !== canonical([...heads].sort())
        )
          return false
        try {
          accept(event)
        } catch {
          return false
        }
        byId.set(id, event)
        heads.clear()
        heads.add(id)
      }
      return true
    },
    get size() {
      return byId.size
    },
    get needsReplay() {
      return pending.size > 0 || proposals.size > 0
    },
    get result() {
      return {
        unmatched: unmatchedReadings(snapshot, proposals),
        snapshot: {
          ...snapshot,
          pendingCount: 0,
          entries: snapshot.entries.slice(),
          revisions: snapshot.revisions.slice(),
          metrics: snapshot.metrics.slice(),
          retractedIds: snapshot.retractedIds.slice(),
        },
        operations: operations.slice(),
        incomplete: pending.size,
      }
    },
  }
}

export function projectPeer(state: PeerState, profile: Profile) {
  return new PeerJournal().project(state, profile)
}

export async function acceptedHistory(state: PeerState, profile: Profile): Promise<string[]> {
  const doc = openPeer(state, profile.accountId)
  return (await readJournal(messages(doc).toArray(), profile)).accepted
}

// A surviving installation can reauthorize only its own uncheckpointed work.
// Preserve causal predecessors and record versions across re-encryption.
export function upgradePeer(state: PeerState, profile: Profile): Promise<PeerState> {
  return upgrade(state, profile)
}

async function upgrade(state: PeerState, profile: Profile, cached?: Loaded): Promise<PeerState> {
  if (!profile.history?.length) return state
  if (cached && cached.byEnvelope.size === messages(cached.doc).length) return state
  const doc = openPeer(state, profile.accountId)
  const unknown = messages(doc)
    .toArray()
    .filter((e) => !cached?.byEnvelope.has(e))
  const { verified, outstanding, excluded } = await readJournal(unknown, profile, true)
  if (!outstanding.length) return state
  if (cached) {
    for (const event of cached.byEnvelope.values()) {
      verified.push(event)
      excluded.delete(event.operation.id)
    }
  }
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
    const { operation, before, resolution, editedAt } = event
    messages(doc).push([await sign({ operation, parents, before, resolution, editedAt })])
    seen.add(key)
  }
  return savePeer(doc, profile.accountId)
}

// Older clients cached unrecognized goal operations as unreadable. Reverify
// the journal when the set of supported operations changes.
const checkpointVersion = 2
export type JournalCheckpoint = {
  version: typeof checkpointVersion
  accountId: string
  deviceId: string
  epoch: number
  revision?: number
  update: string
  vector: number[]
  size: number
  // Position in the saved Yjs array associates each verified event with
  // its envelope without storing a second copy of the ciphertext.
  events: (Authored | null)[]
  unreadable: number
  projection: Projection
}

type Loaded = {
  profileKey: string
  peer: PeerState
  doc: ReturnType<typeof openPeer>
  byEnvelope: Map<string, Authored>
  unreadable: number
  replayed: ReturnType<typeof replay>
}

// One per installation. A failed write or racing sync can supply an older
// replica, so only reuse the replay when both serialized inputs match.
export class PeerJournal {
  #current?: Loaded

  get size() {
    return this.#current?.replayed.size ?? 0
  }

  checkpoint(state: PeerState, profile: Profile): JournalCheckpoint | undefined {
    const loaded = this.#match(state, profile)
    if (!loaded) return
    const { accountId, deviceId, epoch, revision } = profile
    return {
      version: checkpointVersion,
      accountId,
      deviceId,
      epoch,
      revision,
      update: savePeer(loaded.doc, accountId).update,
      vector: Array.from(checkpoint(loaded.doc)),
      size: loaded.replayed.size,
      events: messages(loaded.doc)
        .toArray()
        .map((e) => loaded.byEnvelope.get(e) ?? null),
      unreadable: loaded.unreadable,
      projection: loaded.replayed.checkpoint(),
    }
  }

  // Only call with a device-local, authenticated checkpoint bound to this
  // exact identity generation. Never accept a checkpoint from another peer.
  async resume(profile: Profile, saved: JournalCheckpoint, updates: string[]) {
    const { accountId, deviceId, epoch, revision } = profile
    if (
      saved.version !== checkpointVersion ||
      saved.accountId !== accountId ||
      saved.deviceId !== deviceId ||
      saved.epoch !== epoch ||
      saved.revision !== revision ||
      !saved.update ||
      saved.projection.snapshot.accountId !== accountId ||
      saved.projection.snapshot.timeZone !== profile.timeZone
    )
      throw new Error('Incompatible journal checkpoint')
    const tail = updates.filter(Boolean)
    const fresh = await readJournal(checkpointTail(saved.vector, tail), profile)
    if (fresh.unreadable) throw new Error('Unverified checkpoint tail')
    const events = saved.events.filter((event): event is Authored => event !== null)
    let replayed = replay(profile, events, saved.projection)
    const prefix = { version: 1 as const, accountId, update: saved.update }
    let full: string | undefined
    const peer = Object.freeze({
      version: 1 as const,
      accountId,
      get update() {
        return (full ??= tail.length
          ? restorePeer(accountId, [prefix.update, ...tail]).update
          : prefix.update)
      },
    })
    // The UI can read the projection immediately. Only editing, syncing,
    // or reconciling a fork needs the full transport document.
    let transport: Pick<Loaded, 'doc' | 'byEnvelope'> | undefined
    function materialize() {
      if (transport) return transport
      const doc = openPeer(prefix, accountId)
      const keys = messages(doc).toArray()
      if (keys.length !== saved.events.length) throw new Error('Incomplete journal checkpoint')
      const byEnvelope = new Map<string, Authored>()
      saved.events.forEach((event, i) => {
        if (event) byEnvelope.set(keys[i], event)
      })
      applyTail(doc, tail)
      for (const [key, event] of fresh.byEnvelope) byEnvelope.set(key, event)
      return (transport = { doc, byEnvelope })
    }
    if (!replayed.extend(fresh.verified)) {
      const { doc, byEnvelope } = materialize()
      const ordered = [...new Set(messages(doc).toArray())].flatMap((e) => byEnvelope.get(e) ?? [])
      replayed = replay(profile, ordered)
    }
    this.#current = {
      profileKey: JSON.stringify(profile),
      peer,
      replayed,
      unreadable: saved.unreadable,
      get doc() {
        return materialize().doc
      },
      get byEnvelope() {
        return materialize().byEnvelope
      },
    }
    return peer
  }

  upgrade(state: PeerState, profile: Profile) {
    if (!profile.history?.length) return Promise.resolve(state)
    return upgrade(state, profile, this.#match(state, profile))
  }

  #match(state: PeerState, profile: Profile, profileKey = JSON.stringify(profile)) {
    const cached = this.#current
    if (
      cached &&
      cached.profileKey === profileKey &&
      ((cached.peer === state && Object.isFrozen(state)) ||
        (state.version === 1 &&
          state.accountId === (state.update ? profile.accountId : undefined) &&
          cached.peer.update === state.update))
    )
      return cached
  }

  async #load(state: PeerState, profile: Profile): Promise<Loaded> {
    const profileKey = JSON.stringify(profile)
    const match = this.#match(state, profile, profileKey)
    const cached = this.#current
    // Take exclusive ownership before mutating the replay or Y.Doc.
    // A failed append discards the working copy.
    this.#current = undefined
    const previous = cached?.profileKey === profileKey ? cached : undefined
    if (match) return match
    const doc = openPeer(state, profile.accountId)
    const envelopes = [...new Set(messages(doc).toArray())]
    const missing = envelopes.filter((e) => !previous?.byEnvelope.has(e))
    const fresh = await readJournal(missing, profile)
    const byEnvelope = new Map<string, Authored>()
    for (const envelope of envelopes) {
      const event = previous?.byEnvelope.get(envelope) ?? fresh.byEnvelope.get(envelope)
      if (event) byEnvelope.set(envelope, event)
    }
    return {
      profileKey,
      peer: { ...state },
      doc,
      byEnvelope,
      unreadable: fresh.unreadable,
      replayed: replay(profile, [...byEnvelope.values()]),
    }
  }

  async project(state: PeerState, profile: Profile) {
    const loaded = await this.#load(state, profile)
    this.#current = loaded
    // Callers may retain or edit snapshots. Keep trusted objects private.
    return { ...loaded.replayed.result, unreadable: loaded.unreadable }
  }

  async add(state: PeerState, profile: Profile, operations: readonly Operation[]) {
    const { local } = content(profile)
    const loaded = await this.#load(await this.upgrade(state, profile), profile)
    const vector = checkpoint(loaded.doc)
    const sign = await writer(profile)
    const before = messages(loaded.doc).length
    for (const input of operations) {
      const operation: Operation = JSON.parse(JSON.stringify(input))
      authorize(local, profile.accountId, operation)
      const proposal = loaded.replayed.append(operation)
      if (!proposal) continue
      const envelope = await sign(proposal)
      messages(loaded.doc).push([envelope])
      loaded.byEnvelope.set(envelope, { ...proposal, author: profile.deviceId })
    }
    // A new descendant can change a conflict winner or supply a missing parent.
    if (loaded.replayed.needsReplay) loaded.replayed = replay(profile, [...loaded.byEnvelope.values()])
    const next =
      messages(loaded.doc).length === before
        ? loaded.peer
        : appendPeer(loaded.doc, profile.accountId, loaded.peer, vector)
    loaded.peer = next
    this.#current = loaded
    return next
  }
}

export function addLocals(state: PeerState, profile: Profile, operations: readonly Operation[]) {
  return new PeerJournal().add(state, profile, operations)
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
  journal = new PeerJournal(),
): Promise<PeerState> {
  requireCapability(member(profile, profile.deviceId).device, profile.accountId, 'sync')
  requireCapability(remote, profile.accountId, 'sync')
  requireCapability(member(profile, remote.deviceId).device, profile.accountId, 'sync')
  if (remote.deviceId === profile.deviceId) throw new Error('Cannot sync to self')
  const doc = openPeer(await journal.upgrade(state, profile), profile.accountId)
  await merge(doc, link)
  requireCapability(member(profile, remote.deviceId).device, profile.accountId, 'sync')
  requireCapability(member(profile, profile.deviceId).device, profile.accountId, 'sync')
  const next = savePeer(doc, profile.accountId)
  await commit(next)
  await link.send('stored')
  if ((await link.receive()) !== 'stored') throw new Error('Missing durable acknowledgement')
  return next
}

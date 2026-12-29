import { type Device, createSnapshot, createCountGoal, dayView, logCheck, undoEntry } from '@habit/client'
import * as Y from 'yjs'
import {
  contentIdentity,
  accept,
  invite,
  createGroup,
  append,
  project,
  type Contact,
} from '../src/replica.ts'
import { connect } from '../src/channel.ts'
import { exchange } from '../src/sync.ts'

export const date = '2027-01-04'
export const title = 'Private habit 738'
export async function fixture(local: Device) {
  const device = await contentIdentity(local)
  const doc = new Y.Doc()
  const members = [device.contact]
  let group: ReturnType<typeof createGroup>
  let pc: RTCPeerConnection
  async function state() {
    return project(doc, group, local, members)
  }
  return {
    contact: device.contact,
    async start() {
      group = createGroup(local.accountId, 'UTC')
      const base = createSnapshot(group.accountId, group.timeZone)
      const first = createCountGoal(base, { title, emoji: '🪥', target: 2, weekly: false, start: date })
      await append(doc, group, device, first.lastOperation!, 1)
    },
    async log() {
      const { snapshot, clock } = await state()
      const next = logCheck(snapshot, dayView(snapshot, date).daily[0], date, {
        note: 'Confidential note 921',
      })
      await append(doc, group, device, next.lastOperation!, clock + 1)
      return next.entries.at(-1)!.entryId
    },
    async undo(entryId: string) {
      const { snapshot, clock } = await state()
      const next = undoEntry(snapshot, entryId)
      await append(doc, group, device, next.lastOperation!, clock + 1)
    },
    async status() {
      const { snapshot, review, unreadable } = await state()
      return {
        score: dayView(snapshot, date).dailyScore,
        ids: snapshot.entries.map((e) => e.entryId),
        review,
        unreadable,
      }
    },
    async sync(
      url: string,
      initiator: boolean,
      remote: Device,
      keys?: Pick<Contact, 'signing' | 'receiving'>,
    ) {
      pc = new RTCPeerConnection({ iceServers: [] })
      const link = await connect(pc, url, initiator)
      if (keys) {
        const pair = { signing: keys.signing, receiving: keys.receiving, device: remote }
        if (initiator) link.send(await invite(device, pair, group))
        else group = await accept(device, pair, await link.receive())
        members.push(pair)
      }
      return exchange({ device: local, doc }, remote, link)
    },
    close() {
      pc.close()
    },
  }
}

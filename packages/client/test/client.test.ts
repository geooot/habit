import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyOperation,
  createCountGoal,
  createSnapshot,
  dayView,
  logCheck,
  undoEntry,
} from '../src/index.ts'

const date = '2027-01-01'
const blank = createSnapshot('account', 'America/Los_Angeles')
const base = createCountGoal(blank, {
  title: 'Brush teeth',
  emoji: '🪥',
  weekly: false,
  start: date,
  target: 2,
})
const task = dayView(base, date).daily[0]

test('two independent offline logs, retry and undo converge on one brushing', () => {
  const first = logCheck(base, task, date)
  const second = logCheck(base, task, date, { difficulty: 3, note: 'After dinner' })
  const both = applyOperation(first, second.lastOperation!)
  const reversed = applyOperation(second, first.lastOperation!)
  const replay = applyOperation(both, first.lastOperation!)
  const undo = undoEntry(replay, second.entries[0].entryId)
  assert.deepEqual(
    [base, first, both, replay, undo].map((state) => dayView(state, date).dailyScore),
    [0, 0.5, 1, 1, 0.5],
  )
  assert.deepEqual(dayView(both, date), dayView(reversed, date))
  assert.deepEqual(undo.entries, first.entries)
  assert.deepEqual(second.entries[0].values, { difficulty: 3, note: 'After dinner' })
  assert.equal(applyOperation(undo, second.lastOperation!), undo)
  assert.equal(replay.pendingCount, 3)
  assert.equal(dayView(undo, '2027-01-02').dailyScore, 0)
  assert.equal(dayView(undo, '2026-12-31').dailyScore, null)
})

test('journal replay retains the goal, local identity and exactly one retraction', () => {
  const first = logCheck(base, task, date)
  const second = logCheck(first, task, date)
  const undo = undoEntry(second, second.entries[1].entryId)
  const changes = [base, first, second, undo].map((s) => structuredClone(s.lastOperation!))
  assert.deepEqual(changes.reduce(applyOperation, blank), undo)
  assert.throws(() => logCheck(first, task, '2027-01-02'))
  assert.throws(() => logCheck(first, task, date, { difficulty: 6 }))
  assert.throws(() =>
    createCountGoal(blank, { title: '', emoji: '🎯', weekly: false, start: date, target: 1 }),
  )
})

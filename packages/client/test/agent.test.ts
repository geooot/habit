import assert from 'node:assert/strict'
import test from 'node:test'
import { actions } from '../src/actions.ts'
import { buildGoal } from '../src/agent-goals.ts'
import { tools } from '../src/tools.ts'
import { initialize, addDays, createSnapshot, isoWeek, type Installation } from '../src/index.ts'

async function store() {
  let state = await initialize('test', 'UTC', [], 'Owner')
  const local = (date?: string) =>
    actions(
      state,
      async (next: Installation) => {
        state = structuredClone(next)
      },
      date,
    )
  const create = async (input: unknown) =>
    (await local()).create(tools.habit_create_goal.inputSchema.parse(input))
  const update = async (input: unknown) =>
    (await local()).update(tools.habit_update_goal.inputSchema.parse(input))
  const log = async (input: unknown) => {
    const args = tools.habit_log.inputSchema.parse(input)
    return (await local(args.date)).log(args)
  }
  return { create, update, log, local }
}

test('agent schedules, partial edits, retries and date boundaries preserve prior entries', async () => {
  const { create, update, local, log } = await store()
  const date = '2025-01-05'
  const groceries = await create({ title: 'Groceries', repeat: 'weekdays', weekdays: [7], date, key: 'shop' })
  const wash = await create({ title: 'Laundry', repeat: 'interval', everyDays: 14, date, key: 'wash' })
  const due = async (date: string) => (await local(date)).due().daily.map((t) => t.goalId)
  assert.equal((await due(date)).length, 2)
  assert.deepEqual(await due('2025-01-06'), [])
  assert.deepEqual(await due('2025-01-12'), [groceries.goalId])
  assert.ok((await due('2025-01-19')).includes(wash.goalId))
  await log({ itemId: wash.itemId, key: 'done', date })
  const patch = { goalId: wash.goalId, key: 'update', emoji: '🧺' }
  const edited = await update(patch)
  assert.deepEqual(await update(patch), edited)
  await assert.rejects(update({ ...patch, emoji: '🧼' }), { code: 'key_reused' })
  await assert.rejects(update({ ...patch, date, key: 'past' }), { code: 'invalid_effective_date' })
  await assert.rejects(update({ goalId: wash.goalId, key: 'empty' }), { code: 'empty_update' })
  assert.equal(edited.itemId, wash.itemId)
  const current = (await local(edited.effectiveFrom)).goals().goals.find((g) => g.goalId === wash.goalId)!
  assert.equal(current.emoji, '🧺')
  assert.deepEqual(current.schedule, { kind: 'interval', everyDays: 14, anchor: date })
  const old = (await local(date)).due().daily.find((t) => t.itemId === wash.itemId)!
  assert.equal(old.score, 1)
  assert.equal(old.revisionId, wash.revisionId)
})

test('weekly minute targets retain field identities across scheduled refinements', async () => {
  const { create, update, log, local } = await store()
  const input = {
    title: 'Cardio',
    repeat: 'weekly',
    fields: [{ label: 'Minutes', unit: 'min' }],
    progress: { field: 'Minutes', rule: 'sum' },
    target: 120,
    key: 'cardio',
  }
  const goal = await create(input)
  assert.deepEqual(await create(input), goal)
  await assert.rejects(create({ ...input, fields: [{ label: 'Seconds' }] }), { code: 'key_reused' })
  const before = (await local()).goals()
  const field = before.goals[0].items[0].fields[0]
  assert.equal(before.metrics[0].unit, 'min')
  const first = { itemId: goal.itemId, values: { [field.fieldId]: 45 }, key: 'first' }
  assert.deepEqual(await log(first), await log(first))
  await assert.rejects(log({ ...first, values: { [field.fieldId]: 50 } }), { code: 'key_reused' })
  await log({ ...first, key: 'second', values: { [field.fieldId]: 75 } })
  assert.equal((await local()).due().weekly[0].score, 1)
  const updated = await update({ goalId: goal.goalId, emoji: '🏃', key: 'icon' })
  assert.equal(updated.effectiveFrom, goal.effectiveFrom)
  assert.equal((await local()).due().weekly[0].emoji, '🏃')
  const later = await update({ goalId: goal.goalId, target: 150, key: 'raise' })
  assert.equal(later.effectiveFrom, addDays(isoWeek(before.date).start, 7))
  const future = (await local(later.effectiveFrom)).goals().goals[0]
  assert.equal(future.emoji, '🏃')
  assert.deepEqual(future.items[0].fields, [field])
  assert.deepEqual(future.items[0].target.test, { op: 'atLeast', value: 150 })
  assert.equal((await local()).goals().upcoming.length, 1)
  assert.equal((await local()).due().weekly[0].target, 120)
})

test('single readings, confirmed limits and independent repeated workout sets', async () => {
  const { create, local, log } = await store()
  for (const rule of ['record', 'limit']) {
    const label = rule === 'record' ? 'Weight' : 'Calories'
    const goal = await create({
      title: label,
      repeat: 'daily',
      key: label,
      fields: [{ label }],
      progress: { field: label, rule },
      ...(rule === 'limit' ? { target: 2000 } : {}),
    })
    const field = (await local()).goals().goals.find((g) => g.goalId === goal.goalId)!.items[0].fields[0]
    const entry = {
      itemId: goal.itemId,
      key: label + '-entry',
      values: { [field.fieldId]: rule === 'record' ? 70.5 : 1800 },
      confirmed: rule === 'limit',
    }
    await log(entry)
    assert.equal((await local()).due().daily.find((t) => t.itemId === goal.itemId)!.score, 1)
    await assert.rejects(log({ ...entry, key: 'duplicate' }), { code: 'reading_exists' })
  }
  const workout = await create({
    title: 'Strength',
    repeat: 'weekly',
    items: ['Squats', 'Presses'],
    fields: [
      { label: 'Reps', repeated: true },
      { label: 'Exertion', min: 1, max: 10, repeated: true },
    ],
    key: 'lift',
  })
  const goal = (await local()).goals().goals.find((g) => g.goalId === workout.goalId)!
  const group = goal.items[0].groups[0]
  const row = (effort: number) => ({ [group.fields[0].fieldId]: 10, [group.fields[1].fieldId]: effort })
  const sets = (effort: number) => ({
    itemId: workout.itemId,
    key: 'squats',
    rows: { [group.groupId]: [row(5), row(effort)] },
  })
  await assert.rejects(log(sets(11)), { code: 'invalid_entry' })
  assert.deepEqual(await log(sets(7)), await log(sets(7)))
  const tasks = (await local()).due().weekly
  assert.equal(tasks.find((t) => t.label === 'Squats')!.score, 1)
  assert.equal(tasks.find((t) => t.label === 'Presses')!.score, 0)
})

test('agent field edits preserve the repeat group named in the app', () => {
  const today = '2026-01-01'
  const reps = { label: 'Reps', valueType: 'number', repeated: true } as const
  const initial = buildGoal(
    createSnapshot('owner', 'UTC'),
    { title: 'Workout', repeat: 'daily', fields: [reps], key: 'create' },
    today,
  )
  const snapshot = structuredClone(initial)
  const goal = snapshot.revisions[0]
  const group = goal.items[0].groups[0]
  group.label = 'Set'
  const edited = buildGoal(
    snapshot,
    { goalId: goal.goalId, fields: [reps, { ...reps, label: 'Load' }], key: 'add-load' },
    today,
  )
  const updated = edited.revisions[0].items[0].groups[0]
  assert.equal(updated.groupId, group.groupId)
  assert.equal(updated.label, 'Set')
  assert.equal(updated.fields.length, 2)
})

test('unused goals can move their start and change rules without accumulating revisions', async () => {
  const { create, update, local, log } = await store()
  const goal = await create({ title: 'Walk', key: 'walk', repeat: 'daily', date: '2025-01-01' })
  const goalId = goal.goalId
  const edit = await update({ goalId, repeat: 'weekly', target: 3, date: '2025-01-08', key: 'edit' })
  assert.equal(edit.revisionId, goal.revisionId)
  assert.equal(edit.effectiveFrom, '2025-01-08')
  assert.equal((await local('2025-01-01')).due().daily.length, 0)
  assert.equal((await local('2025-01-08')).due().weekly[0].target, 3)
  await log({ itemId: goal.itemId, date: '2025-01-08', key: 'first' })
  const change = await update({
    goalId,
    title: 'Outside',
    emoji: '🌱',
    preferredTime: '12:30',
    target: 4,
    key: 'change',
  })
  const history = (await local('2025-01-08')).due().weekly[0]
  assert.equal(history.title, 'Outside')
  assert.equal(history.label, 'Outside')
  assert.equal(history.emoji, '🌱')
  assert.equal(history.target, 3)
  assert.equal(history.entries.length, 1)
  const edited = await update({ goalId, target: 6, key: 'revise' })
  assert.equal(edited.effectiveFrom, change.effectiveFrom)
  assert.equal(edited.revisionId, change.revisionId)
  const view = (await local()).goals()
  assert.equal(view.upcoming.length, 1)
  assert.equal(view.goals[0].preferredTime, '12:30')
  assert.deepEqual(view.upcoming[0].items[0].target.test, { op: 'atLeast', value: 6 })
  await update({ goalId, cancelUpcoming: true, key: 'cancel' })
  assert.equal((await local()).goals().upcoming.length, 0)
  assert.deepEqual(await update({ goalId, target: 6, key: 'revise' }), edited)
  await assert.rejects(update({ goalId, cancelUpcoming: true, key: 'cancel-again' }), {
    code: 'invalid_cancellation',
  })
})

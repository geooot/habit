import { createSignal, For, Show, untrack } from 'solid-js'
import type { Change, Entry, Field, Group, Snapshot, Task, Values } from '@habit/client'
import { displayDate } from './Calendar'
import { Form, type CommonProps } from './Forms'
import { groupLabel, itemFor, measurementLabel, metricFor, taskLabel, totalLabel, valueLabel } from './goals'
import { Icon } from './Icon'

function Fields(props: { snapshot: Snapshot; fields: Field[]; initial?: Values; prefix: string }) {
  return (
    <For each={props.fields}>
      {(field) => {
        const metric = untrack(() => metricFor(props.snapshot, field))
        const value = String(props.initial?.[field.fieldId] ?? '')
        const name = props.prefix + field.fieldId
        const choices = metric.choices ?? [
          { id: 'true', label: 'Yes' },
          { id: 'false', label: 'No' },
        ]
        return (
          <label>
            {measurementLabel(metric, field.label)}
            {field.required ? '' : ' (optional)'}
            <Show
              when={metric.valueType === 'boolean' || metric.valueType === 'choice'}
              fallback={
                <input
                  type={metric.valueType}
                  required={field.required}
                  name={name}
                  value={value}
                  min={field.min}
                  max={field.max}
                  step={metric.valueType === 'number' ? (field.step ?? 'any') : undefined}
                  inputmode={metric.valueType === 'number' ? 'decimal' : undefined}
                  pattern={field.required && metric.valueType === 'text' ? '.*\\S.*' : undefined}
                />
              }
            >
              <select name={name} required={field.required} value={value}>
                <option value="">Choose…</option>
                {choices.map((choice) => (
                  <option value={choice.id} selected={choice.id === value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </Show>
          </label>
        )
      }}
    </For>
  )
}

function readValues(data: FormData, snapshot: Snapshot, fields: Field[], prefix = '') {
  const result: Values = {}
  for (const field of fields) {
    const text = String(data.get(prefix + field.fieldId) ?? '').trim()
    if (!text) continue
    const type = metricFor(snapshot, field).valueType
    result[field.fieldId] = type === 'number' ? Number(text) : type === 'boolean' ? text === 'true' : text
  }
  return result
}

type Row = Entry['rows'][string][number]
function RowEditor(props: { snapshot: Snapshot; group: Group; rows: Row[]; update: (rows: Row[]) => void }) {
  const label = () => groupLabel(props.group.label)
  const noun = () => label().toLowerCase()
  return (
    <>
      <For each={props.rows}>
        {(row, i) => (
          <div class="block box repeat-row">
            <div class="split">
              <h2>
                {label()} {i() + 1}
              </h2>
              <button
                type="button"
                class="action"
                aria-label={'Remove ' + noun() + ' ' + (i() + 1)}
                disabled={props.rows.length <= props.group.minRows}
                onClick={() => props.update(props.rows.filter((r) => r !== row))}
              >
                <Icon name="close" />
              </button>
            </div>
            <div class="measure-grid">
              <Fields
                snapshot={props.snapshot}
                fields={props.group.fields}
                initial={row.values}
                prefix={row.rowId + ':'}
              />
            </div>
          </div>
        )}
      </For>
      <div class="split repeat-actions">
        <button
          type="button"
          class="link"
          onClick={() => props.update([...props.rows, { rowId: crypto.randomUUID(), values: {} }])}
        >
          Add {noun()}
        </button>
        <Show when={props.rows.length}>
          <button
            type="button"
            class="link"
            onClick={(e) => {
              const data = new FormData(e.currentTarget.form!)
              const last = props.rows.at(-1)!
              props.update([
                ...props.rows,
                {
                  rowId: crypto.randomUUID(),
                  values: readValues(data, props.snapshot, props.group.fields, last.rowId + ':'),
                },
              ])
            }}
          >
            Copy last {noun()}
          </button>
        </Show>
      </div>
    </>
  )
}

type EntryProps = CommonProps & {
  task: Task
  snapshot: Snapshot
  backLabel: string
  save: (change: Change) => void
  undo: (previous: Entry) => void
  preview: boolean
  previous?: Entry
}

function EntryEditor(props: EntryProps & { edit: (entry: Entry) => void }) {
  const { item, previous } = untrack(() => {
    const item = itemFor(props.snapshot, props.task)
    return {
      item,
      previous: props.previous ?? (item.mode === 'onePerWindow' ? props.task.entries[0] : undefined),
    }
  })
  const measure = item.target.measure
  const summedField =
    measure.op === 'sum'
      ? item.groups.flatMap((group) => group.fields).find((field) => field.fieldId === measure.fieldId)
      : undefined
  const [rows, setRows] = createSignal<Entry['rows']>(
    Object.fromEntries(
      item.groups.map((group) => [
        group.groupId,
        previous?.rows[group.groupId] ??
          Array.from({ length: group.minRows }, () => ({ rowId: crypto.randomUUID(), values: {} })),
      ]),
    ),
  )
  const [changed, setChanged] = createSignal(false)
  const [difficulty, setDifficulty] = createSignal<number | undefined>(
    previous?.values.difficulty as number | undefined,
  )
  const readOnly = () => props.preview || (props.task.settled && !previous)
  const date = () => previous?.activityDate ?? props.date
  const canDiscard = () => !changed() || window.confirm('Discard this draft?')
  function save(form: HTMLFormElement) {
    if (readOnly()) return props.back()
    const data = new FormData(form)
    const { goalId, itemId, revisionId, windowStart } = props.task
    const entry: Entry = {
      ...previous,
      entryId: previous?.entryId ?? crypto.randomUUID(),
      accountId: props.snapshot.accountId,
      goalId,
      itemId,
      revisionId,
      windowStart,
      activityDate: date(),
      recordedAt: previous?.recordedAt ?? new Date().toISOString(),
      confirmed: data.has('confirmed'),
      values: readValues(data, props.snapshot, item.fields),
      rows: Object.fromEntries(
        item.groups.map((group) => [
          group.groupId,
          rows()[group.groupId].map(({ rowId }) => ({
            rowId,
            values: readValues(data, props.snapshot, group.fields, rowId + ':'),
          })),
        ]),
      ),
    }
    const note = String(data.get('note') ?? '').trim()
    if (note) entry.values.note = note
    const rating = difficulty()
    if (rating) entry.values.difficulty = rating
    props.save(previous ? { kind: 'correct', previous, entry } : { kind: 'log', entry })
  }
  function summary(values: Values, fields: Field[]) {
    return fields
      .filter((f) => Object.hasOwn(values, f.fieldId))
      .map((f) => f.label + ' ' + valueLabel(values[f.fieldId], metricFor(props.snapshot, f)))
      .join(' · ')
  }
  return (
    <Form
      {...props}
      edited={changed()}
      action={readOnly() ? 'Done' : previous ? 'Save changes' : 'Save check-in'}
      save={save}
    >
      <h1>
        {props.task.emoji} {taskLabel(props.task)}
      </h1>
      <p class="sub hint">
        {displayDate(date())} · {totalLabel(props.snapshot, props.task)}
      </p>
      <div class="panes">
        <Show when={!readOnly()}>
          <div onInput={() => setChanged(true)}>
            <Fields snapshot={props.snapshot} fields={item.fields} prefix="" initial={previous?.values} />
            <Show when={item.groups.length && measure.op === 'entries'}>
              <p class="sub hint">Everything you save here counts as one check-in.</p>
            </Show>
            <Show when={summedField}>
              {(field) => (
                <p class="sub hint">Habit adds up all values for {field().label} in this check-in.</p>
              )}
            </Show>
            <For each={item.groups}>
              {(group) => (
                <RowEditor
                  snapshot={props.snapshot}
                  group={group}
                  rows={rows()[group.groupId]}
                  update={(next) => {
                    setChanged(true)
                    setRows((current) => ({ ...current, [group.groupId]: next }))
                  }}
                />
              )}
            </For>
            <Show when={item.target.requireConfirmation}>
              <label class="toggle">
                <input type="checkbox" name="confirmed" checked={previous?.confirmed ?? false} />
                This is my final total
              </label>
              <p class="sub">
                {previous
                  ? 'If you change the total, save it first. Then reopen this check-in to confirm it.'
                  : 'You can save now and confirm your total later.'}
              </p>
            </Show>
            <details open={!!previous?.values.note || !!previous?.values.difficulty}>
              <summary>Notes and difficulty (optional)</summary>
              <label>
                Notes
                <textarea rows={3} name="note" value={String(previous?.values.note ?? '')} />
              </label>
              <h2 class="section">How difficult was it?</h2>
              <div class="rating" role="group" aria-label="Difficulty, optional">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    type="button"
                    aria-pressed={difficulty() === n ? 'true' : 'false'}
                    onClick={() => {
                      setDifficulty(difficulty() === n ? undefined : n)
                      setChanged(true)
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div class="split sub">
                <span>Easy</span>
                <span>Hard</span>
              </div>
            </details>
          </div>
        </Show>
        <Show when={props.task.entries.length}>
          <div>
            <h2 class="section">Check-ins</h2>
            <div class="block">
              <For each={props.task.entries}>
                {(entry) => (
                  <div class="row history">
                    <div class="copy">
                      {displayDate(entry.activityDate)}
                      <Show when={summary(entry.values, item.fields)}>
                        {(text) => <small>{text()}</small>}
                      </Show>
                      <For each={item.groups}>
                        {(group) => (
                          <For each={entry.rows[group.groupId]}>
                            {(row, i) => (
                              <small>
                                {groupLabel(group.label)} {i() + 1} · {summary(row.values, group.fields)}
                              </small>
                            )}
                          </For>
                        )}
                      </For>
                      <Show when={entry.values.difficulty}>
                        <small>Difficulty {entry.values.difficulty} of 5</small>
                      </Show>
                      <Show when={entry.values.note}>
                        <small>{entry.values.note}</small>
                      </Show>
                    </div>
                    <Show when={!props.preview}>
                      <div class="history-actions">
                        <Show when={entry.entryId !== previous?.entryId}>
                          <button
                            type="button"
                            class="link"
                            disabled={props.busy}
                            onClick={() => {
                              if (canDiscard()) props.edit(entry)
                            }}
                          >
                            Edit
                          </button>
                        </Show>
                        <button
                          type="button"
                          class="link"
                          disabled={props.busy}
                          onClick={() => {
                            if (canDiscard()) props.undo(entry)
                          }}
                        >
                          Undo
                        </button>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>
      </div>
    </Form>
  )
}
export function EntryForm(props: EntryProps) {
  const [editing, setEditing] = createSignal(untrack(() => props.previous))
  return (
    <Show keyed when={editing()} fallback={<EntryEditor {...props} edit={setEditing} />}>
      {(entry) => <EntryEditor {...props} previous={entry} edit={setEditing} />}
    </Show>
  )
}

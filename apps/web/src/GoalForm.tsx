import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import {
  isoWeek,
  type Change,
  type Field,
  type GoalRevision,
  type Item,
  type Metric,
  type Schedule,
  type Snapshot,
  type Weekday,
} from '@habit/client'
import { displayDate } from './Calendar'
import { EmojiSheet, Form, type CommonProps } from './Forms'
import { MetricSheet } from './MetricSheet'
import { Icon } from './Icon'
import { metricFor, metricTypes, nextStart, scheduleName, weekdays } from './goals'

type Measurement = { metric: Metric; fieldId: string; repeated: boolean }
const allDays: Weekday[] = [1, 2, 3, 4, 5, 6, 7]
type Repeat = 'day' | 'week' | 'interval' | 'days'

export function GoalForm(
  props: CommonProps & {
    snapshot: Snapshot
    previous?: GoalRevision
    save: (changes: Change[], archive?: boolean) => void
    backLabel: string
  },
) {
  const previous = untrack(() => props.previous)
  const original = previous?.items[0]
  const fields = (list: Field[], repeated: boolean) =>
    list.map((field) => ({ fieldId: field.fieldId, metric: metricFor(props.snapshot, field), repeated }))
  const [measurements, setMeasurements] = createSignal<Measurement[]>(
    untrack(() =>
      original
        ? [
            ...fields(original.fields, false),
            ...original.groups.flatMap((group) => fields(group.fields, true)),
          ]
        : [],
    ),
  )
  const target = original?.target
  const [counts, setCounts] = createSignal(
    target && 'fieldId' in target.measure ? target.measure.fieldId : '',
  )
  const [rule, setRule] = createSignal(
    target?.measure.op === 'present' ? 'record' : target?.test.op === 'atMost' ? 'limit' : 'minimum',
  )
  const limit = () => rule() === 'limit'
  const record = () => !!selected() && (!number() || rule() === 'record')
  const [sheet, setSheet] = createSignal(false)
  const [emoji, setEmoji] = createSignal(previous?.emoji ?? '🎯')
  const [title, setTitle] = createSignal(previous?.title ?? '')
  const [amount, setAmount] = createSignal(
    target && 'value' in target.test && typeof target.test.value === 'number'
      ? String(target.test.value)
      : '1',
  )
  const oldSchedule = previous?.schedule
  const [repeat, setRepeat] = createSignal<Repeat>(
    !oldSchedule || (oldSchedule.kind === 'days' && oldSchedule.weekdays.length === 7)
      ? 'day'
      : oldSchedule.kind,
  )
  const [days, setDays] = createSignal<Weekday[]>(oldSchedule?.kind === 'days' ? oldSchedule.weekdays : [1])
  const [every, setEvery] = createSignal(
    oldSchedule?.kind === 'interval' ? String(oldSchedule.everyDays) : '14',
  )
  const [items, setItems] = createSignal(
    (previous?.items.length ?? 0) > 1 ? previous!.items.map((item) => item.label).join('\n') : '',
  )
  const [date, setDate] = createSignal('')
  const [changed, setChanged] = createSignal(false)
  const [message, setMessage] = createSignal('')
  const selected = createMemo(() => measurements().find((field) => field.fieldId === counts())?.metric)
  const number = () => selected()?.valueType === 'number'
  const minimum = () => nextStart(props.date, previous, repeat() === 'week')
  const start = () => date() || minimum()
  const available = () =>
    props.snapshot.metrics.filter(
      (metric) => !metric.archivedAt && !measurements().some((m) => m.metric.metricId === metric.metricId),
    )
  const option = (measurement: Measurement) =>
    measurement.metric.valueType === 'number'
      ? measurement.metric.label
      : 'Record ' + measurement.metric.label
  function schedule(): Schedule {
    if (repeat() === 'week') return { kind: 'week' }
    if (repeat() === 'interval') {
      const anchor =
        oldSchedule?.kind === 'interval' && oldSchedule.everyDays === Number(every())
          ? oldSchedule.anchor
          : start()
      return { kind: 'interval', anchor, everyDays: Number(every()) }
    }
    return { kind: 'days', weekdays: repeat() === 'day' ? allDays : days() }
  }
  const choose = (id: string) => {
    setCounts(id)
    setRule('minimum')
    setChanged(true)
  }
  function build(archive = false) {
    if (
      previous &&
      (repeat() === 'week' || oldSchedule?.kind === 'week') &&
      isoWeek(start()).start !== start()
    ) {
      setMessage('Choose a Monday for changes to a weekly goal.')
      return
    }
    if (start() < minimum() && previous) {
      setMessage('Select a date on or after ' + displayDate(minimum()) + '.')
      return
    }
    if (archive && previous) {
      if (
        window.confirm(
          'Archive ' +
            previous.title +
            ' from ' +
            displayDate(start()) +
            '? Earlier check-ins will stay in history.',
        )
      ) {
        props.save(
          [
            {
              kind: 'revision',
              revision: {
                ...previous,
                revisionId: crypto.randomUUID(),
                effectiveFrom: start(),
                state: 'archived',
              },
            },
          ],
          true,
        )
      }
      return
    }
    const labels = items()
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    if (labels.length === 1 || new Set(labels).size !== labels.length) {
      setMessage('Use two or more different item names, or leave the list blank.')
      return
    }
    const active = measurements()
    const byRow = (repeated: boolean) =>
      active
        .filter((m) => m.repeated === repeated)
        .map(({ metric, fieldId }) => ({
          metricId: metric.metricId,
          fieldId,
          label: metric.label,
          required: fieldId === counts() || repeated,
        }))
    const rows = byRow(true)
    const ceiling = number() && limit()
    if (number() && !record() && !ceiling && !(Number(amount()) > 0)) {
      setMessage('Enter a target greater than zero.')
      return
    }
    const goalTitle = title().trim()
    const required: Item['target'] = record()
      ? {
          measure: { op: 'present', fieldId: counts() },
          test: { op: 'equals', value: true },
          requireConfirmation: false,
        }
      : {
          measure: number() ? { op: 'sum', fieldId: counts() } : { op: 'entries' },
          test: { op: ceiling ? 'atMost' : 'atLeast', value: Number(amount()) },
          requireConfirmation: ceiling,
        }
    const changes: Change[] = active
      .filter(({ metric }) => !props.snapshot.metrics.some((m) => m.metricId === metric.metricId))
      .map(({ metric }) => ({ kind: 'metric', metric }))
    const savedItems: Item[] = (labels.length ? labels : [goalTitle]).map((label) => {
      const existing =
        !labels.length && previous?.items.length === 1
          ? original
          : previous?.items.find((item) => item.label === label)
      return {
        itemId: existing?.itemId ?? crypto.randomUUID(),
        label,
        fields: byRow(false),
        mode: ceiling || (number() && record()) ? 'onePerWindow' : 'events',
        groups: rows.length
          ? [
              {
                groupId: existing?.groups[0]?.groupId ?? crypto.randomUUID(),
                label: 'Row',
                minRows: 1,
                fields: rows,
              },
            ]
          : [],
        target: required,
      }
    })
    changes.push({
      kind: 'revision',
      revision: {
        goalId: previous?.goalId ?? crypto.randomUUID(),
        revisionId: crypto.randomUUID(),
        effectiveFrom: start(),
        state: 'active',
        title: goalTitle,
        emoji: emoji(),
        schedule: schedule(),
        items: savedItems,
      },
    })
    props.save(changes)
  }
  return (
    <>
      <Form
        {...props}
        error={message() || props.error}
        edited={changed()}
        action={previous ? 'Save changes' : 'Create goal'}
        save={() => build()}
      >
        <div
          onInput={() => {
            setChanged(true)
            setMessage('')
          }}
        >
          <h1>{previous ? 'Edit goal' : 'New goal'}</h1>
          <div class="panes">
            <div>
              <div class="goal-heading">
                <div>
                  <span class="field-title">Icon</span>
                  <EmojiSheet
                    emoji={emoji()}
                    choose={(value) => {
                      setEmoji(value)
                      setChanged(true)
                    }}
                  />
                </div>
                <label>
                  Goal name
                  <input
                    required
                    pattern=".*\S.*"
                    title="Enter a goal name"
                    placeholder="e.g. Read"
                    value={title()}
                    onInput={(e) => setTitle(e.currentTarget.value)}
                  />
                </label>
              </div>
              <label>
                Repeat
                <select
                  value={repeat()}
                  onChange={(e) => {
                    setRepeat(e.currentTarget.value as Repeat)
                    setDate('')
                  }}
                >
                  <option value="day">Every day</option>
                  <option value="days">Specific weekdays</option>
                  <option value="interval">Every few days</option>
                  <option value="week">Every week</option>
                </select>
              </label>
              <Show when={repeat() === 'days'}>
                <div class="rating weekdays" role="group" aria-label="Weekdays">
                  {allDays.map((day) => (
                    <button
                      type="button"
                      aria-pressed={days().includes(day) ? 'true' : 'false'}
                      onClick={() => {
                        setChanged(true)
                        setDays((current) =>
                          current.includes(day)
                            ? current.length === 1
                              ? current
                              : current.filter((d) => d !== day)
                            : [...current, day].sort(),
                        )
                      }}
                    >
                      {weekdays[day - 1]}
                    </button>
                  ))}
                </div>
              </Show>
              <Show when={repeat() === 'interval'}>
                <label>
                  Days between check-ins
                  <input
                    type="number"
                    min="1"
                    required
                    inputmode="numeric"
                    value={every()}
                    onInput={(e) => setEvery(e.currentTarget.value)}
                  />
                </label>
              </Show>
              <label>
                {previous ? 'Effective from' : 'Starts on'}
                <input
                  type="date"
                  required
                  min={previous ? minimum() : undefined}
                  value={start()}
                  onInput={(e) => setDate(e.currentTarget.value)}
                />
              </label>
              <Show when={previous}>
                <p class="sub hint">
                  Earlier check-ins keep their original rules.{' '}
                  {oldSchedule?.kind === 'week' || repeat() === 'week'
                    ? 'Weekly changes start on Mondays.'
                    : ''}
                </p>
              </Show>
              <Show when={!previous && repeat() === 'week'}>
                <p class="sub hint">
                  The first week runs from your start date through Sunday. The full target applies.
                </p>
              </Show>
            </div>
            <div>
              <div class="section metric-head">
                <h2>Metrics</h2>
                <button type="button" class="link" onClick={() => setSheet(true)}>
                  <Icon name="plus" size={17} />
                  Add metric
                </button>
              </div>
              <Show
                when={measurements().length}
                fallback={
                  <p class="sub">Track a value with each check-in, like pages read or how you felt.</p>
                }
              >
                <div class="block">
                  <For each={measurements()}>
                    {(m) => (
                      <div class="row metric-row">
                        <span class="copy">
                          {m.metric.label}
                          <small>
                            {metricTypes[m.metric.valueType]}
                            {m.metric.unit ? ' · ' + m.metric.unit : ''}
                            {m.repeated ? ' · Each row' : ''}
                          </small>
                          <small>{counts() === m.fieldId ? 'Counts toward target' : 'Log only'}</small>
                        </span>
                        <button
                          type="button"
                          class="action"
                          aria-label={'Remove ' + m.metric.label}
                          onClick={() => {
                            setChanged(true)
                            setMeasurements((current) => current.filter((field) => field !== m))
                            if (counts() === m.fieldId) choose('')
                          }}
                        >
                          <Icon name="close" size={18} />
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
              <label>
                What counts?
                <select value={counts()} onChange={(e) => choose(e.currentTarget.value)}>
                  <option value="">Number of check-ins</option>
                  <For each={measurements()}>{(m) => <option value={m.fieldId}>{option(m)}</option>}</For>
                </select>
              </label>
              <Show when={number()}>
                <label>
                  Comparison
                  <select value={rule()} onChange={(e) => setRule(e.currentTarget.value)}>
                    <option value="minimum">At least · add values together</option>
                    <option value="record">Record one reading</option>
                    <option value="limit">At most · confirm one total</option>
                  </select>
                </label>
              </Show>
              <Show when={!record()}>
                <label>
                  Target{number() && selected()?.unit ? ' (' + selected()!.unit + ')' : ''}
                  <input
                    type="number"
                    required
                    min={number() ? '0' : '1'}
                    step={number() ? 'any' : '1'}
                    inputmode={number() ? 'decimal' : 'numeric'}
                    value={amount()}
                    onInput={(e) => setAmount(e.currentTarget.value)}
                  />
                </label>
              </Show>
              <details open={!!items()}>
                <summary>Track items independently</summary>
                <p class="sub">Each item has its own target and uses the same metrics.</p>
                <label>
                  Items, one per line
                  <textarea
                    rows={3}
                    placeholder={'Squat\nRow\nPress'}
                    value={items()}
                    onInput={(e) => setItems(e.currentTarget.value)}
                  />
                </label>
              </details>
            </div>
          </div>
          <h2 class="section">Preview</h2>
          <div class="goal-preview block box">
            <span class="symbol">{emoji()}</span>
            <span class="copy">
              {title().trim() || 'New goal'}
              <small>
                {selected()
                  ? !record()
                    ? (limit() ? 'At most ' : 'At least ') +
                      amount() +
                      ' ' +
                      (selected()!.unit || selected()!.label)
                    : 'Record ' + selected()!.label
                  : amount() + ' ' + (amount() === '1' ? 'check-in' : 'check-ins')}{' '}
                · {scheduleName(schedule())}
              </small>
              <small>Starts {displayDate(start())}</small>
            </span>
          </div>
          <Show when={previous?.state === 'active'}>
            <button type="button" disabled={props.busy} class="danger wide" onClick={() => build(true)}>
              Archive goal
            </button>
          </Show>
        </div>
      </Form>
      <Show when={sheet()}>
        <MetricSheet
          available={available()}
          close={() => setSheet(false)}
          save={(metric, counts, repeated) => {
            const fieldId = crypto.randomUUID()
            setMeasurements((current) => [...current, { metric, fieldId, repeated }])
            setChanged(true)
            if (counts) choose(fieldId)
          }}
        />
      </Show>
    </>
  )
}

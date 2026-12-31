import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import {
  isoWeek,
  goalEdit,
  appearanceChanges,
  type Change,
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
import {
  allFields,
  groupLabel,
  measurementLabel,
  metricFor,
  metricTypes,
  nextStart,
  scheduleName,
  weekdays,
} from './goals'

type Measurement = { metric: Metric; fieldId: string }
const allDays: Weekday[] = [1, 2, 3, 4, 5, 6, 7]
const methods = {
  check: 'Check it off',
  count: 'Count how many times',
  minimum: 'Reach a target',
  limit: 'Stay under a limit',
  record: 'Record a value',
}
type Method = keyof typeof methods
const trackingHints: Record<Method, string> = {
  check: 'Check in once to mark it done.',
  count: 'Each check-in counts once.',
  minimum: 'Each check-in adds to your total.',
  limit: 'Enter one total and confirm it when you’re done.',
  record: 'Check in by recording a value, like your weight or mood.',
}

function trackingMethod(target?: Item['target']): Method {
  if (!target) return 'check'
  if (target.measure.op === 'present') return 'record'
  if ('fieldId' in target.measure) return target.test.op === 'atMost' ? 'limit' : 'minimum'
  return target.test.op === 'atLeast' && target.test.value === 1 ? 'check' : 'count'
}

type Repeat = 'day' | 'week' | 'interval' | 'days'

function activity(existing?: Item) {
  const [name, setName] = createSignal(existing?.label ?? '')
  return { existing, name, setName }
}

export function GoalForm(
  props: CommonProps & {
    snapshot: Snapshot
    previous?: GoalRevision
    save: (changes: Change[]) => void
    backLabel: string
  },
) {
  const previous = untrack(() => props.previous)
  const original = previous?.items[0]
  const [measurements, setMeasurements] = createSignal<Measurement[]>(
    untrack(() =>
      original
        ? allFields(original).map((field) => ({
            fieldId: field.fieldId,
            metric: metricFor(props.snapshot, field),
          }))
        : [],
    ),
  )
  const [repeatedIds, setRepeatedIds] = createSignal(
    original?.groups.flatMap((group) => group.fields.map((field) => field.fieldId)) ?? [],
  )
  const repeated = (field: Measurement) => repeatedIds().includes(field.fieldId)
  const hasRepeats = () => measurements().some(repeated)
  const originalName = groupLabel(original?.groups[0]?.label)
  const [groupName, setGroupName] = createSignal(original?.groups.length ? originalName : '')
  const repeatLabel = () => groupName().trim() || 'Reading'
  const target = original?.target
  const [counts, setCounts] = createSignal(
    target && 'fieldId' in target.measure ? target.measure.fieldId : '',
  )
  const [method, setMethod] = createSignal<Method>(trackingMethod(target))
  const limit = () => method() === 'limit'
  const record = () => method() === 'record'
  const measured = () => method() !== 'check' && method() !== 'count'
  const [sheet, setSheet] = createSignal<'progress' | 'change' | 'detail'>()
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
  const [activities, setActivities] = createSignal(
    previous && previous.items.length > 1 ? previous.items.map(activity) : [activity(), activity()],
  )
  const namedActivities = createMemo(() => activities().filter((a) => a.name().trim()))
  let activitySection!: HTMLDetailsElement
  const [date, setDate] = createSignal('')
  const [changed, setChanged] = createSignal(false)
  const [message, setMessage] = createSignal('')
  const selected = createMemo(() => measurements().find((field) => field.fieldId === counts())?.metric)
  const number = () => selected()?.valueType === 'number'
  const plan = createMemo(
    () => previous && goalEdit(props.snapshot, props.date, previous, repeat() === 'week'),
  )
  const start = () => date() || plan()?.start || props.date
  const layout = () =>
    JSON.stringify([counts(), method(), measurements().map((m) => [m.fieldId, repeated(m)])])
  const initialLayout = untrack(layout)
  const initialAmount = untrack(amount)
  const ruleValues = () =>
    JSON.stringify([
      repeat(),
      repeat() === 'days' && days(),
      repeat() === 'interval' && every(),
      namedActivities().map((a) => [a.existing?.itemId, a.name().trim()]),
      layout(),
      hasRepeats() && repeatLabel(),
      Number(amount()),
    ])
  const initial = untrack(ruleValues)
  const [reactivate, setReactivate] = createSignal(false)
  const rulesChanged = () => ruleValues() !== initial || reactivate()
  const appearanceChanged = () =>
    previous && (title().trim() !== previous.title || emoji() !== (previous.emoji ?? '🎯'))
  const showDate = () =>
    !previous || rulesChanged() || (plan()?.replace && (!appearanceChanged() || !!date()))
  const [archiveDate, setArchiveDate] = createSignal('')
  const archiveMinimum = () => nextStart(props.date, previous, false)
  const available = () =>
    props.snapshot.metrics.filter(
      (metric) => !metric.archivedAt && !measurements().some((m) => m.metric.metricId === metric.metricId),
    )
  const details = () => measurements().filter((m) => m.fieldId !== counts())
  const eligible = (metric: Metric) => record() || metric.valueType === 'number'
  const choices = createMemo(() => measurements().filter((m) => eligible(m.metric)))
  const showPicker = () => choices().length > 1 || (!selected() && choices().length === 1)
  function changeMethod(next: Method) {
    const measurement = selected()
    const keepAmount = (limit() || method() === 'minimum') && (next === 'minimum' || next === 'limit')
    setMethod(next)
    if (!measured() || (measurement && !eligible(measurement))) setCounts('')
    if (keepAmount) return
    if (next === 'check' || next === 'record') setAmount('1')
    else if (next === 'count') setAmount('2')
    else setAmount('')
  }
  function previewTarget() {
    const metric = selected()
    if (!measured()) return amount() + (amount() === '1' ? ' check-in' : ' check-ins')
    if (!metric) return methods[method()]
    if (record()) return 'Record ' + metric.label
    if (!amount()) return methods[method()]
    return (limit() ? 'At most ' : 'At least ') + amount() + ' ' + (metric.unit || metric.label)
  }
  function activityHint() {
    const period =
      repeat() === 'week' ? 'each week' : repeat() === 'day' ? 'each day' : 'on each scheduled day'
    const metric = selected()
    if (record()) return 'Record a value for each activity ' + period + '.'
    if (!measured() && amount()) {
      const times = amount() === '1' ? 'once' : amount() === '2' ? 'twice' : amount() + ' times'
      return 'Check in for each activity ' + times + ' ' + period + '.'
    }
    if (!metric || !amount()) return 'Each activity follows the same schedule.'
    const quantity = amount() + ' ' + (metric.unit || metric.label)
    return limit()
      ? 'Each activity has its own limit of ' + quantity + ' ' + period + '.'
      : 'Aim for at least ' + quantity + ' per activity ' + period + '.'
  }
  function schedule(): Schedule {
    if (repeat() === 'week') return { kind: 'week' }
    if (repeat() === 'interval') {
      const anchor =
        oldSchedule?.kind === 'interval' &&
        oldSchedule.everyDays === Number(every()) &&
        !(plan()?.replace && start() !== previous?.effectiveFrom)
          ? oldSchedule.anchor
          : start()
      return { kind: 'interval', anchor, everyDays: Number(every()) }
    }
    return { kind: 'days', weekdays: repeat() === 'day' ? allDays : days() }
  }
  function build(archive = false) {
    if (archive && previous) {
      const day = archiveDate() || archiveMinimum()
      if (day < archiveMinimum() || (previous.schedule.kind === 'week' && isoWeek(day).start !== day)) {
        setMessage(
          'Choose a valid archive date' + (previous.schedule.kind === 'week' ? ' on a Monday.' : '.'),
        )
        return
      }
      if (
        window.confirm(
          'Archive ' +
            previous.title +
            ' from ' +
            displayDate(day) +
            '? Earlier check-ins will stay in history.',
        )
      ) {
        props.save([
          {
            kind: 'edit',
            previousId: previous.revisionId,
            today: props.date,
            replace: false,
            revision: {
              ...previous,
              revisionId: crypto.randomUUID(),
              effectiveFrom: day,
              state: 'archived',
            },
          },
        ])
      }
      return
    }
    if (measured() && !selected()) {
      setMessage('Choose a measurement to track progress.')
      return
    }
    const edit = plan()
    const goalTitle = title().trim()
    const changes: Change[] = previous
      ? appearanceChanges(previous, {
          title: goalTitle,
          emoji: emoji() === '🎯' && !previous.emoji ? undefined : emoji(),
        })
      : []
    if (previous && !rulesChanged() && !(edit?.replace && start() !== previous.effectiveFrom)) {
      if (changes.length) props.save(changes)
      else props.back()
      return
    }
    if (edit?.monday && isoWeek(start()).start !== start()) {
      setMessage('Choose a Monday for changes to a weekly goal.')
      return
    }
    if (edit?.minimum && start() < edit.minimum) {
      setMessage('Select a date on or after ' + displayDate(edit.minimum) + '.')
      return
    }
    const names = namedActivities().map((a) => a.name().trim())
    if (names.length === 1 || new Set(names).size !== names.length) {
      activitySection.open = true
      setMessage(
        names.length === 1
          ? 'Add a second activity or clear the first to track one goal.'
          : 'Give each activity a different name.',
      )
      return
    }
    const active = measurements()
    const byRow = (perGroup: boolean) =>
      active
        .filter((m) => repeated(m) === perGroup)
        .map(({ metric, fieldId }) => ({
          metricId: metric.metricId,
          fieldId,
          label: metric.label,
          required: fieldId === counts() || perGroup,
        }))
    const rows = byRow(true)
    const ceiling = number() && limit()
    if (number() && !record() && !ceiling && !(Number(amount()) > 0)) {
      setMessage('Enter a target greater than zero.')
      return
    }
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
    changes.push(
      ...active
        .filter(({ metric }) => !props.snapshot.metrics.some((m) => m.metricId === metric.metricId))
        .map(({ metric }) => ({ kind: 'metric' as const, metric })),
    )
    const entries = names.length ? namedActivities() : [undefined]
    const savedItems: Item[] = entries.map((entry) => {
      const label = entry ? entry.name().trim() : goalTitle
      const existing = entry ? entry.existing : previous?.items.length === 1 ? original : undefined
      // Keep constraints, row settings and progress rules authored outside
      // this form when only the schedule, date or target value changed.
      if (existing && layout() === initialLayout) {
        const { test } = existing.target
        const target =
          amount() !== initialAmount && (test.op === 'atLeast' || test.op === 'atMost')
            ? { ...existing.target, test: { ...test, value: Number(amount()) } }
            : existing.target
        return {
          ...existing,
          groups:
            repeatLabel() === originalName
              ? existing.groups
              : existing.groups.map((group) => ({ ...group, label: repeatLabel() })),
          target,
          label: !entry && existing.label !== previous?.title ? existing.label : label,
        }
      }
      return {
        itemId: existing?.itemId ?? crypto.randomUUID(),
        label,
        fields: byRow(false),
        mode: ceiling || (number() && record()) ? 'onePerWindow' : 'events',
        groups: rows.length
          ? [
              {
                groupId: existing?.groups[0]?.groupId ?? crypto.randomUUID(),
                label: repeatLabel(),
                minRows: 1,
                fields: rows,
              },
            ]
          : [],
        target: required,
      }
    })
    const revision: GoalRevision = {
      goalId: previous?.goalId ?? crypto.randomUUID(),
      revisionId: crypto.randomUUID(),
      effectiveFrom: start(),
      state: previous?.state === 'archived' && !reactivate() ? 'archived' : 'active',
      title: goalTitle,
      emoji: emoji(),
      schedule: schedule(),
      items: savedItems,
    }
    changes.push(
      previous && edit
        ? {
            kind: 'edit',
            previousId: previous.revisionId,
            today: props.date,
            replace: edit.replace,
            revision,
          }
        : { kind: 'revision', revision },
    )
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
              <Show when={previous?.state === 'archived'}>
                <label class="toggle">
                  <input
                    type="checkbox"
                    checked={reactivate()}
                    onChange={(e) => setReactivate(e.currentTarget.checked)}
                  />
                  Reactivate goal
                </label>
              </Show>
              <label>
                How often?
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
                  Repeat every (days)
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
              <Show when={showDate()}>
                <label>
                  {previous && (!plan()?.replace || plan()?.upcoming)
                    ? 'Apply changes starting'
                    : 'Starts on'}
                  <input
                    type="date"
                    required
                    min={plan()?.minimum}
                    value={start()}
                    onInput={(e) => setDate(e.currentTarget.value)}
                  />
                </label>
                <Show when={previous && (!plan()?.replace || plan()?.upcoming)}>
                  <p class="sub hint">
                    Earlier check-ins keep their original rules.{' '}
                    {plan()?.monday ? 'Weekly changes start on Mondays.' : ''}
                  </p>
                </Show>
              </Show>
              <Show when={appearanceChanged()}>
                <p class="sub hint">Name and icon changes apply immediately, including in history.</p>
              </Show>
              <Show when={showDate() && !plan()?.minimum && repeat() === 'week'}>
                <p class="sub hint">
                  The first week runs from your start date through Sunday. The full target applies.
                </p>
              </Show>
            </div>
            <div>
              <label>
                How will you track it?
                <select value={method()} onChange={(e) => changeMethod(e.currentTarget.value as Method)}>
                  {Object.entries(methods).map(([value, label]) => (
                    <option value={value}>{label}</option>
                  ))}
                </select>
              </label>
              <p class="sub hint">
                {record() && selected()?.valueType === 'boolean'
                  ? 'Either answer counts as a check-in, including “No”.'
                  : trackingHints[method()]}
              </p>
              <Show when={measured()}>
                <Show
                  when={showPicker()}
                  fallback={
                    <Show when={selected()}>
                      {(metric) => (
                        <p class="progress-measurement">
                          Progress based on <strong>{measurementLabel(metric())}</strong>
                        </p>
                      )}
                    </Show>
                  }
                >
                  <label>
                    Which measurement counts toward your goal?
                    <select required value={counts()} onChange={(e) => setCounts(e.currentTarget.value)}>
                      <option value="" disabled>
                        Choose a measurement
                      </option>
                      <For each={choices()}>
                        {(m) => (
                          <option value={m.fieldId} selected={counts() === m.fieldId}>
                            {measurementLabel(m.metric)}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>
                </Show>
                <button
                  type="button"
                  class="link"
                  onClick={() => setSheet(selected() ? 'change' : 'progress')}
                >
                  <Show when={!selected()}>
                    <Icon name="plus" size={17} />
                  </Show>
                  {selected() ? 'Change measurement' : 'Add measurement'}
                </button>
              </Show>
              <Show when={method() !== 'check' && !record()}>
                <label>
                  {limit() ? 'Limit' : 'Target'}
                  {method() === 'count'
                    ? ' (check-ins)'
                    : selected()?.unit
                      ? ' (' + selected()!.unit + ')'
                      : ''}
                  <input
                    type="number"
                    required
                    min={method() === 'count' ? '1' : '0'}
                    step={method() === 'count' ? '1' : 'any'}
                    inputmode={method() === 'count' ? 'numeric' : 'decimal'}
                    value={amount()}
                    onInput={(e) => setAmount(e.currentTarget.value)}
                  />
                </label>
              </Show>
              <details open={details().length > 0 || hasRepeats()}>
                <summary>Track more details</summary>
                <p class="sub">
                  Record details like the book you read or how you felt. These don’t affect progress.
                </p>
                <Show when={details().length}>
                  <div class="block">
                    <For each={details()}>
                      {(m) => (
                        <div class="row metric-row">
                          <span class="copy">
                            {m.metric.label}
                            <small>
                              {metricTypes[m.metric.valueType]}
                              {m.metric.unit ? ' · ' + m.metric.unit : ''}
                              {repeated(m) ? ' · Per ' + repeatLabel().toLowerCase() : ''}
                            </small>
                          </span>
                          <button
                            type="button"
                            class="action"
                            aria-label={'Remove ' + m.metric.label}
                            onClick={() => {
                              setChanged(true)
                              setMeasurements((current) => current.filter((field) => field !== m))
                            }}
                          >
                            <Icon name="close" size={18} />
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
                <button type="button" class="link" onClick={() => setSheet('detail')}>
                  <Icon name="plus" size={17} /> Add detail
                </button>
                <Show when={measurements().length}>
                  <details open={!!original?.groups.length}>
                    <summary>Repeat measurements in one check-in</summary>
                    <p class="sub">
                      Choose what to record together, like reps and weight for each set or time and distance
                      for each lap.
                    </p>
                    <For each={measurements()}>
                      {(field) => (
                        <label class="toggle">
                          <input
                            type="checkbox"
                            checked={repeated(field)}
                            onChange={(e) =>
                              setRepeatedIds((ids) =>
                                e.currentTarget.checked
                                  ? [...ids, field.fieldId]
                                  : ids.filter((id) => id !== field.fieldId),
                              )
                            }
                          />
                          {field.metric.label}
                        </label>
                      )}
                    </For>
                    <Show when={hasRepeats()}>
                      <label>
                        What do you call each group?
                        <input
                          value={groupName()}
                          placeholder="e.g. Set, Lap, or Reading"
                          onInput={(e) => setGroupName(e.currentTarget.value)}
                        />
                      </label>
                      <p class="sub hint">
                        Each check-in starts with {repeatLabel()} 1. Fill in all selected measurements before
                        saving.
                      </p>
                    </Show>
                  </details>
                </Show>
              </details>
              <details
                ref={(el) => {
                  activitySection = el
                }}
                open={!!previous && previous.items.length > 1}
              >
                <summary>Track activities separately</summary>
                <p class="sub">
                  Use activities to track two or more related parts of the same goal. {activityHint()}
                </p>
                <For each={activities()}>
                  {(field, index) => (
                    <div class="activity-field">
                      <label>
                        Activity {index() + 1}
                        <input
                          placeholder={['e.g. Spanish', 'e.g. French'][index()] ?? 'Activity name'}
                          value={field.name()}
                          onInput={(e) => field.setName(e.currentTarget.value)}
                        />
                      </label>
                      <button
                        type="button"
                        class="action"
                        aria-label={'Remove activity ' + (index() + 1)}
                        disabled={activities().length <= 2 && !field.name()}
                        onClick={() => {
                          // Keep two inputs, but never reuse a removed activity's history.
                          setActivities((current) =>
                            current.length > 2
                              ? current.filter((a) => a !== field)
                              : current.map((a) => (a === field ? activity() : a)),
                          )
                          setChanged(true)
                          setMessage('')
                        }}
                      >
                        <Icon name="close" size={18} />
                      </button>
                    </div>
                  )}
                </For>
                <button
                  type="button"
                  class="link"
                  onClick={() => setActivities((current) => [...current, activity()])}
                >
                  <Icon name="plus" size={17} /> Add activity
                </button>
              </details>
            </div>
          </div>
          <h2 class="section">Preview</h2>
          <For each={namedActivities().length ? namedActivities() : [undefined]}>
            {(field) => (
              <div class="goal-preview block box">
                <span class="symbol">{emoji()}</span>
                <span class="copy">
                  {title().trim() || 'New goal'}
                  {field ? ' · ' + field.name().trim() : ''}
                  <small>
                    {previewTarget()} · {scheduleName(schedule())}
                  </small>
                  <Show when={showDate()}>
                    <small>Starts {displayDate(start())}</small>
                  </Show>
                </span>
              </div>
            )}
          </For>
          <Show when={plan()?.canCancel}>
            <button
              type="button"
              disabled={props.busy}
              class="danger wide"
              onClick={() => {
                if (previous && window.confirm('Cancel the scheduled change for ' + previous.title + '?'))
                  props.save([
                    {
                      kind: 'cancel',
                      goalId: previous.goalId,
                      revisionId: previous.revisionId,
                      today: props.date,
                    },
                  ])
              }}
            >
              Cancel scheduled change
            </button>
          </Show>
          <Show when={previous?.state === 'active'}>
            <details>
              <summary>Archive goal</summary>
              <label>
                Archive from
                <input
                  type="date"
                  form="archive-goal"
                  min={archiveMinimum()}
                  value={archiveDate() || archiveMinimum()}
                  onInput={(e) => setArchiveDate(e.currentTarget.value)}
                />
              </label>
              <button type="button" disabled={props.busy} class="danger wide" onClick={() => build(true)}>
                Confirm archive
              </button>
            </details>
          </Show>
        </div>
      </Form>
      <Show when={sheet()}>
        <MetricSheet
          purpose={sheet()!}
          numericOnly={sheet() !== 'detail' && !record()}
          available={available().filter((metric) => sheet() === 'detail' || eligible(metric))}
          close={() => setSheet(undefined)}
          save={(metric) => {
            const fieldId = crypto.randomUUID()
            setMeasurements((current) => [...current, { metric, fieldId }])
            setChanged(true)
            setMessage('')
            if (sheet() !== 'detail') setCounts(fieldId)
          }}
        />
      </Show>
    </>
  )
}

import { addDays, metricHistory, type Entry, type Snapshot } from '@habit/client'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { allFields, latestGoals, valueLabel } from './goals'
import { displayDate } from './Calendar'
import { Icon } from './Icon'

function options(snapshot: Snapshot) {
  const choices: { label: string; goalId: string; itemId: string }[] = []
  for (const goal of latestGoals(snapshot)) {
    const versions = snapshot.revisions
      .filter((r) => r.goalId === goal.goalId)
      .toSorted((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    const items = new Map(versions.flatMap((rev) => rev.items.map((item) => [item.itemId, item] as const)))
    for (const { itemId, label } of items.values())
      choices.push({ label: goal.title + (items.size > 1 ? ' · ' + label : ''), goalId: goal.goalId, itemId })
  }
  return choices
}

export function Progress(props: { snapshot: Snapshot; today: string; edit: (entry: Entry) => void }) {
  const [itemId, setItemId] = createSignal('')
  const [metricId, setMetricId] = createSignal('')
  const [showPoints, setShowPoints] = createSignal(false)
  const [end, setEnd] = createSignal('')
  const choices = createMemo(() => options(props.snapshot))
  const selected = createMemo(() => choices().find((option) => option.itemId === itemId()) ?? choices()[0])
  const metrics = createMemo(() => {
    const ids = new Set(
      props.snapshot.revisions
        .filter((r) => r.goalId === selected()?.goalId)
        .flatMap((r) => r.items.filter((i) => i.itemId === selected().itemId))
        .flatMap(allFields)
        .map((field) => field.metricId),
    )
    return props.snapshot.metrics.filter((metric) => ids.has(metric.metricId))
  })
  const metric = createMemo(() => metrics().find((m) => m.metricId === metricId()))
  const points = () => metric()?.valueType === 'number' && showPoints()
  const days = createMemo(() => Array.from({ length: 7 }, (_, i) => addDays(end() || props.today, i - 6)))
  const samples = createMemo(() => {
    const option = selected()
    if (!option) return []
    const { goalId, itemId } = option
    const id = metric()?.metricId
    return id
      ? metricHistory(props.snapshot, goalId, itemId, id)
      : props.snapshot.entries
          .filter((entry) => entry.itemId === itemId && entry.goalId === goalId)
          .map((entry) => ({ entryId: entry.entryId, activityDate: entry.activityDate, value: 1 }))
  })
  const byDate = createMemo(() => Map.groupBy(samples(), (sample) => sample.activityDate))
  const readings = (date: string) => byDate().get(date) ?? []
  const amounts = createMemo(() =>
    days().map((date) => {
      const values = readings(date)
      if (!values.length) return null
      if (points()) return Number(values.at(-1)!.value)
      if (metric()?.valueType === 'number')
        return Number(values.reduce((sum, s) => sum + Number(s.value), 0).toPrecision(12))
      return values.length
    }),
  )
  const range = createMemo(() => {
    if (points()) {
      const values = days().flatMap((date) => readings(date).map((sample) => Number(sample.value)))
      const low = values.length ? Math.min(...values) : 0
      const high = values.length ? Math.max(...values) : 0
      return { baseline: 0, low, span: high - low }
    }
    const values = amounts().map((n) => n ?? 0)
    const low = Math.min(0, ...values)
    const high = Math.max(0, ...values)
    const span = high - low || 1
    return { baseline: (100 * -low) / span, low, span }
  })
  const entries = createMemo(() => {
    const ids = new Set(
      samples()
        .filter((s) => s.activityDate >= days()[0] && s.activityDate <= days()[6])
        .map((s) => s.entryId),
    )
    return props.snapshot.entries
      .filter((e) => ids.has(e.entryId))
      .toSorted(
        (a, b) => b.activityDate.localeCompare(a.activityDate) || b.recordedAt.localeCompare(a.recordedAt),
      )
  })
  const short = (date: string) => displayDate(date, { month: 'short', day: 'numeric' })
  function label(entry: Entry) {
    const m = metric()
    return m
      ? samples()
          .filter((sample) => sample.entryId === entry.entryId)
          .map((sample) => valueLabel(sample.value, m))
          .join(', ')
      : entry.values.note || 'Check-in'
  }
  return (
    <main>
      <div class="head">
        <h1>Progress</h1>
      </div>
      <div class="pad">
        <Show when={selected()} fallback={<p class="message">Create a goal to see your check-ins here.</p>}>
          <div class="panes">
            <div>
              <label>
                Goal
                <select
                  value={selected().itemId}
                  onChange={(e) => {
                    setItemId(e.currentTarget.value)
                    setMetricId('')
                  }}
                >
                  <For each={choices()}>
                    {(option) => <option value={option.itemId}>{option.label}</option>}
                  </For>
                </select>
              </label>
              <label>
                Metric
                <select
                  value={metricId()}
                  onChange={(e) => {
                    setMetricId(e.currentTarget.value)
                    setShowPoints(false)
                  }}
                >
                  <option value="">Check-ins</option>
                  <For each={metrics()}>
                    {(m) => (
                      <option value={m.metricId}>
                        {m.label}
                        {m.unit ? ' (' + m.unit + ')' : ''}
                      </option>
                    )}
                  </For>
                </select>
              </label>
              <Show when={metric()?.valueType === 'number'}>
                <div class="rating" role="group" aria-label="Chart type">
                  <button aria-pressed={points() ? 'false' : 'true'} onClick={() => setShowPoints(false)}>
                    Daily totals
                  </button>
                  <button aria-pressed={points() ? 'true' : 'false'} onClick={() => setShowPoints(true)}>
                    Readings
                  </button>
                </div>
              </Show>
              <div class="section">
                <button
                  class="action"
                  aria-label="Previous seven days"
                  onClick={() => setEnd(addDays(days()[6], -7))}
                >
                  <Icon name="back" />
                </button>
                <h2>
                  {short(days()[0])} – {short(days()[6])}
                </h2>
                <button
                  class="action"
                  aria-label="Next seven days"
                  disabled={days()[6] >= props.today}
                  onClick={() => {
                    const next = addDays(days()[6], 7)
                    setEnd(next > props.today ? props.today : next)
                  }}
                >
                  <Icon name="next" />
                </button>
              </div>
              <div class="block box">
                <h2>
                  {metric()?.valueType === 'number'
                    ? (points() ? 'Readings · ' : 'Daily total · ') + (metric()?.unit || metric()?.label)
                    : metric()
                      ? 'Values recorded'
                      : 'Daily check-ins'}
                </h2>
                <p class="sub">
                  {days()[6] === props.today ? 'Today is still in progress. ' : ''}A dash means no record.
                  {points() ? ' Labels show the last reading each day.' : ''}
                </p>
                <div class="chart" role="list" aria-label="Daily values">
                  <For each={days()}>
                    {(date, i) => {
                      const value = () => amounts()[i()]
                      return (
                        <div
                          role="listitem"
                          class="bar"
                          aria-label={
                            displayDate(date) +
                            ', ' +
                            (points() && readings(date).length
                              ? readings(date)
                                  .map((s) => s.value)
                                  .join(', ')
                              : (value() ?? 'No record'))
                          }
                        >
                          <small>{value() ?? '—'}</small>
                          <span class="column">
                            <Show
                              when={points()}
                              fallback={
                                <i
                                  style={{
                                    bottom:
                                      range().baseline +
                                      (Math.min(0, value() ?? 0) * 100) / range().span +
                                      '%',
                                    height: (Math.abs(value() ?? 0) * 100) / range().span + '%',
                                    'min-height': value() === null ? '0' : '3px',
                                  }}
                                />
                              }
                            >
                              <For each={readings(date)}>
                                {(sample) => (
                                  <span
                                    class="reading"
                                    style={{
                                      bottom:
                                        (range().span
                                          ? ((Number(sample.value) - range().low) / range().span) * 90 + 5
                                          : 50) + '%',
                                    }}
                                  />
                                )}
                              </For>
                            </Show>
                          </span>
                          <small>{displayDate(date, { weekday: 'short' })}</small>
                        </div>
                      )
                    }}
                  </For>
                </div>
              </div>
            </div>
            <div>
              <h2 class="section">Source entries</h2>
              <div class="block">
                <For each={entries()} fallback={<p class="message">No entries in this period.</p>}>
                  {(entry) => (
                    <div class="row">
                      <button class="body" onClick={() => props.edit(entry)}>
                        <span class="copy">
                          {label(entry)}
                          <small>{displayDate(entry.activityDate)}</small>
                        </span>
                        <span class="chevron">
                          <Icon name="next" size={18} />
                        </span>
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </div>
        </Show>
      </div>
    </main>
  )
}

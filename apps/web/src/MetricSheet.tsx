import { createSignal, For, onSettled, Show } from 'solid-js'
import { type Metric } from '@habit/client'
import { Icon } from './Icon'
import { metricTypes } from './goals'

export function MetricSheet(props: {
  available: Metric[]
  close: () => void
  save: (metric: Metric, counts: boolean, repeated: boolean) => void
}) {
  let dialog!: HTMLDialogElement
  const [reuse, setReuse] = createSignal('')
  const [type, setType] = createSignal<Metric['valueType']>('number')
  const [choicesError, setChoicesError] = createSignal('')
  onSettled(() => {
    dialog.showModal()
  })
  function submit(form: HTMLFormElement) {
    const data = new FormData(form)
    const read = (name: string) => String(data.get(name) ?? '').trim()
    let metric = props.available.find((m) => m.metricId === reuse())
    if (!metric) {
      metric = { metricId: crypto.randomUUID(), label: read('label'), valueType: type() }
      if (type() === 'number' && read('unit')) metric.unit = read('unit')
      if (type() === 'choice') {
        const values = read('options')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
        if (values.length < 2 || new Set(values.map((v) => v.toLowerCase())).size !== values.length) {
          setChoicesError('Enter at least two different options, separated by commas.')
          form.querySelector<HTMLInputElement>('input[name=options]')?.focus()
          return
        }
        metric.choices = values.map((label) => ({ label, id: crypto.randomUUID() }))
      }
    }
    props.save(metric, data.has('counts'), data.has('repeated'))
    dialog.close()
  }
  return (
    <dialog
      aria-labelledby="metric-title"
      ref={(el) => {
        dialog = el
      }}
      onClose={props.close}
      onClick={(e) => {
        if (e.target === dialog) dialog.close()
      }}
    >
      <form
        class="panel metric-panel"
        onSubmit={(e) => {
          e.preventDefault()
          submit(e.currentTarget)
        }}
      >
        <div class="handle" />
        <div class="split">
          <h2 id="metric-title">Add metric</h2>
          <button type="button" class="link" aria-label="Close" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <Show when={props.available.length}>
          <label>
            Metric
            <select onChange={(e) => setReuse(e.currentTarget.value)}>
              <option value="">Create a new metric</option>
              <For each={props.available}>
                {(m) => (
                  <option value={m.metricId}>
                    {m.label} · {m.unit || metricTypes[m.valueType]}
                  </option>
                )}
              </For>
            </select>
          </label>
        </Show>
        <Show when={!reuse()}>
          <label>
            Metric name
            <input required pattern=".*\S.*" name="label" placeholder="e.g. Pages" />
          </label>
          <label>
            Type
            <select value={type()} onChange={(e) => setType(e.currentTarget.value as Metric['valueType'])}>
              {Object.entries(metricTypes).map(([key, label]) => (
                <option value={key}>{label}</option>
              ))}
            </select>
          </label>
          <Show when={type() === 'number'}>
            <label>
              Unit (optional)
              <input name="unit" placeholder="e.g. pages" />
            </label>
          </Show>
          <Show when={type() === 'choice'}>
            <label>
              Options
              <input
                name="options"
                required
                placeholder="Low, medium, high"
                onInput={() => setChoicesError('')}
              />
            </label>
            <Show when={choicesError()}>
              <p role="alert">{choicesError()}</p>
            </Show>
          </Show>
        </Show>
        <label class="toggle">
          <input type="checkbox" name="counts" /> Use for progress
        </label>
        <label class="toggle">
          <input type="checkbox" name="repeated" /> Repeat in rows
        </label>
        <p class="sub">Group related measurements in a row, like reps and weight for each set.</p>
        <button class="primary wide" type="submit">
          Add metric
        </button>
      </form>
    </dialog>
  )
}

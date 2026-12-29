import { createSignal, For, Show, type Element } from 'solid-js'
import type { Task } from '@habit/client'
import { displayDate } from './Calendar'
import { Icon } from './Icon'

type CommonProps = {
  back: () => void
  busy: boolean
  error: string
  date: string
}
export type GoalInput = { title: string; emoji: string; weekly: boolean; target: number; start: string }
export type Metadata = { difficulty?: number; note?: string }

function Form(
  props: CommonProps & {
    children: Element
    backLabel: string
    edited: boolean
    action: string
    save: () => void
  },
) {
  function cancel() {
    if (!props.edited || window.confirm('Discard your changes?')) props.back()
  }
  return (
    <form
      class="focused app"
      onSubmit={(e) => {
        e.preventDefault()
        props.save()
      }}
    >
      <main>
        <div class="form">
          <button class="link back" type="button" disabled={props.busy} onClick={cancel}>
            <Icon name="back" size={18} />
            {props.backLabel}
          </button>
          {props.children}
        </div>
      </main>
      <footer>
        <Show when={props.error}>
          <p role="alert">{props.error}</p>
        </Show>
        <button type="submit" disabled={props.busy} class="primary">
          {props.busy ? 'Saving…' : props.action}
        </button>
      </footer>
    </form>
  )
}

const suggestions =
  '🎯 🪥 🚿 🛏️ 🧺 🛒 🏃 🏋️ 🥗 ⚖️ 💧 📚 🧘 🌱 💤 ✍️ 🐾 💊 🧹 🥾 🚲 🎨 🎹 🍎 🌙 ☀️ 🪴 🧠 ❤️ 💻'.split(' ')
const segmenter = new Intl.Segmenter()

function EmojiSheet(props: { emoji: string; choose: (value: string) => void }) {
  let sheet!: HTMLDialogElement
  let custom!: HTMLInputElement
  function choose(value: string) {
    props.choose(value)
    sheet.close()
  }
  function useCustom() {
    const value = custom.value.trim()
    if (
      [...segmenter.segment(value)].length !== 1 ||
      !/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value)
    ) {
      custom.setCustomValidity('Enter one emoji.')
      custom.reportValidity()
    } else choose(value)
  }
  return (
    <>
      <button
        type="button"
        class="emoji-toggle"
        aria-label="Choose icon"
        onClick={() => {
          custom.value = ''
          custom.setCustomValidity('')
          sheet.showModal()
        }}
      >
        <span class="symbol">{props.emoji}</span>
        <Icon name="down" size={15} />
      </button>
      <dialog
        ref={(el) => {
          sheet = el
        }}
        aria-labelledby="icons-title"
        onClick={(e) => {
          if (e.target === sheet) sheet.close()
        }}
      >
        <div class="panel emoji-panel">
          <div class="handle" />
          <div class="split">
            <h2 id="icons-title">Choose icon</h2>
            <button class="link" type="button" aria-label="Close" onClick={() => sheet.close()}>
              <Icon name="close" />
            </button>
          </div>
          <div class="emoji-grid">
            {suggestions.map((emoji) => (
              <button
                type="button"
                aria-pressed={props.emoji === emoji ? 'true' : 'false'}
                onClick={() => choose(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
          <label>
            Custom emoji
            <input
              form="custom-icon"
              ref={(el) => {
                custom = el
              }}
              onInput={(e) => e.currentTarget.setCustomValidity('')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  useCustom()
                }
              }}
            />
          </label>
          <button type="button" class="primary wide" onClick={useCustom}>
            Use emoji
          </button>
        </div>
      </dialog>
    </>
  )
}

export function GoalForm(props: CommonProps & { save: (input: GoalInput) => void; backLabel: string }) {
  const [emoji, setEmoji] = createSignal('🎯')
  const [title, setTitle] = createSignal('')
  const [target, setTarget] = createSignal('1')
  const [weekly, setWeekly] = createSignal(false)
  return (
    <Form
      {...props}
      edited={!!title() || emoji() !== '🎯' || target() !== '1' || weekly()}
      action="Create goal"
      save={() => {
        props.save({
          title: title().trim(),
          emoji: emoji(),
          target: Number(target()),
          weekly: weekly(),
          start: props.date,
        })
      }}
    >
      <h1>New goal</h1>
      <div class="goal-heading">
        <div>
          <span class="field-title">Icon</span>
          <EmojiSheet emoji={emoji()} choose={setEmoji} />
        </div>
        <label>
          Goal name
          <input
            required
            pattern=".*\S.*"
            title="Enter a goal name"
            placeholder="e.g. Read"
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
        </label>
      </div>
      <label>
        Repeat
        <select onChange={(e) => setWeekly(e.currentTarget.value === 'week')}>
          <option value="day">Every day</option>
          <option value="week">Every week</option>
        </select>
      </label>
      <label>
        Target
        <input
          type="number"
          required
          min="1"
          step="1"
          inputmode="numeric"
          value="1"
          onInput={(e) => setTarget(e.currentTarget.value)}
        />
      </label>
      <p class="sub hint">Count check-ins {weekly() ? 'across the week, Monday to Sunday.' : 'each day.'}</p>
      <h2 class="section">Preview</h2>
      <div class="goal-preview block box">
        <span class="symbol">{emoji()}</span>
        <span class="copy">
          {title().trim() || 'New goal'}
          <small>
            {target() || '…'} {target() === '1' ? 'check-in' : 'check-ins'} per {weekly() ? 'week' : 'day'}
          </small>
          <small>Starts {displayDate(props.date)}</small>
        </span>
      </div>
    </Form>
  )
}

export function EntryForm(
  props: CommonProps & {
    task: Task
    save: (metadata: Metadata) => void
    undo: (id: string) => void
    preview: boolean
  },
) {
  const [difficulty, setDifficulty] = createSignal<number>()
  const [note, setNote] = createSignal('')
  const readOnly = () => props.preview || props.task.settled
  return (
    <Form
      {...props}
      backLabel="Day"
      edited={!!difficulty() || !!note()}
      action={readOnly() ? 'Done' : 'Save check-in'}
      save={() => {
        if (readOnly()) return props.back()
        props.save({ difficulty: difficulty(), note: note().trim() || undefined })
      }}
    >
      <h1>
        {props.task.emoji} {props.task.title}
      </h1>
      <p class="sub hint">
        {displayDate(props.date)} · {props.task.actual ?? 0} of {props.task.target} check-ins
      </p>
      <Show when={!readOnly()}>
        <h2 class="section">How hard was it?</h2>
        <div class="rating" role="group" aria-label="Difficulty, optional">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              type="button"
              aria-pressed={difficulty() === n ? 'true' : 'false'}
              onClick={() => setDifficulty(difficulty() === n ? undefined : n)}
            >
              {n}
            </button>
          ))}
        </div>
        <div class="split sub">
          <span>Easy</span>
          <span>Hard</span>
        </div>
        <label>
          Notes (optional)
          <textarea rows={3} onInput={(e) => setNote(e.currentTarget.value)} />
        </label>
      </Show>
      <Show when={props.task.entries.length}>
        <h2 class="section">Check-ins</h2>
        <div class="block">
          <For each={props.task.entries}>
            {(entry) => (
              <div class="row history">
                <div class="copy">
                  {displayDate(entry.activityDate)}
                  <Show when={entry.values.difficulty}>
                    <small>Difficulty {entry.values.difficulty} of 5</small>
                  </Show>
                  <Show when={entry.values.note}>
                    <small>{entry.values.note}</small>
                  </Show>
                </div>
                <Show when={!props.preview}>
                  <button
                    type="button"
                    class="link"
                    disabled={props.busy}
                    onClick={() => {
                      if (
                        (!difficulty() && !note()) ||
                        window.confirm('Discard this draft and undo the saved check-in?')
                      )
                        props.undo(entry.entryId)
                    }}
                  >
                    Undo
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </Form>
  )
}

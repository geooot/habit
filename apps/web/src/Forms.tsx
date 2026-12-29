import { onSettled, Show, type Element } from 'solid-js'
import { Icon } from './Icon'

export type CommonProps = {
  back: () => void
  guard: (canLeave: () => boolean) => () => void
  busy: boolean
  error: string
  date: string
}

export function Form(
  props: CommonProps & {
    children: Element
    backLabel: string
    edited: boolean
    action: string
    save: (form: HTMLFormElement) => void
  },
) {
  const canLeave = () => !props.edited || window.confirm('Discard your changes?')
  onSettled(() => props.guard(canLeave))
  function cancel() {
    if (canLeave()) props.back()
  }
  return (
    <form
      class="focused app"
      onSubmit={(e) => {
        e.preventDefault()
        props.save(e.currentTarget)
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

export function EmojiSheet(props: { emoji: string; choose: (value: string) => void }) {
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

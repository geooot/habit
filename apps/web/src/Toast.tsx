import { onSettled, Show } from 'solid-js'

const motion = matchMedia('(prefers-reduced-motion: no-preference)')

export function Toast(props: { message: string; busy: boolean; undo?: () => void; dismiss: () => void }) {
  let pill!: HTMLDivElement
  let undoButton: HTMLButtonElement | undefined
  let start: PointerEvent | undefined
  let closing = false

  function dismiss(x = 0, y = 10) {
    if (closing) return
    closing = true
    if (!motion.matches) return props.dismiss()
    const exit = pill.animate(
      { opacity: 0, transform: `translate(${x}px, ${y}px) scale(.95)` },
      { duration: 160, easing: 'ease-out', fill: 'forwards' },
    )
    exit.onfinish = props.dismiss
  }

  onSettled(() => {
    const timer = window.setTimeout(() => dismiss(), 6000)
    const tap = (event: MouseEvent) => {
      if (!undoButton?.contains(event.target as Node)) dismiss()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }
    // Let the original tap reach the calendar, tasks or navigation.
    document.addEventListener('click', tap, true)
    document.addEventListener('keydown', escape)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('click', tap, true)
      document.removeEventListener('keydown', escape)
    }
  })

  return (
    <div class="toast-area">
      <div
        class="toast"
        role="status"
        ref={(el) => {
          pill = el
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || closing) return
          start = event
          // Capture on the original target so a stationary tap still activates Undo.
          const target = event.target as Element
          target.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (start?.pointerId !== event.pointerId) return
          pill.style.translate =
            event.clientX - start.clientX + 'px ' + (event.clientY - start.clientY) + 'px'
        }}
        onPointerUp={(event) => {
          if (start?.pointerId !== event.pointerId) return
          const x = event.clientX - start.clientX
          const y = event.clientY - start.clientY
          start = undefined
          const distance = Math.hypot(x, y)
          if (distance >= 32) dismiss((56 * x) / distance, (56 * y) / distance)
          else pill.style.translate = ''
        }}
        onPointerCancel={() => {
          start = undefined
          pill.style.translate = ''
        }}
      >
        <span>{props.message}</span>
        <Show when={props.undo}>
          <button
            ref={(el) => {
              undoButton = el
            }}
            disabled={props.busy}
            onClick={() => {
              if (!closing) props.undo?.()
            }}
          >
            Undo
          </button>
        </Show>
      </div>
    </div>
  )
}

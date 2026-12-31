import { createSignal, Show } from 'solid-js'
import { Icon } from './Icon'

type InstallPrompt = Event & {
  prompt(): Promise<unknown>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

// The browser can offer installation before the user navigates to Settings.
const standalone = matchMedia('(display-mode: standalone)')
const [installed, setInstalled] = createSignal(
  standalone.matches || ('standalone' in navigator && navigator.standalone === true),
)
let prompt: InstallPrompt | undefined
function markInstalled() {
  prompt = undefined
  setInstalled(true)
}
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  prompt = event as InstallPrompt
})
window.addEventListener('appinstalled', markInstalled)
standalone.addEventListener('change', () => {
  if (standalone.matches) markInstalled()
})

export function HomeScreen(props: { settings?: boolean }) {
  let guide!: HTMLDialogElement

  async function add() {
    if (prompt) {
      const event = prompt
      prompt = undefined
      try {
        await event.prompt()
        if ((await event.userChoice).outcome === 'accepted') setInstalled(true)
        return
      } catch {
        // A browser may revoke the single-use prompt before the user taps.
      }
    }
    if (guide.isConnected) guide.showModal()
  }

  function InstallButton() {
    return (
      <button class={props.settings ? 'block link install' : 'link install'} onClick={() => void add()}>
        <Icon name="homeScreen" size={19} />
        Add to Home Screen
      </button>
    )
  }

  return (
    <Show when={!installed()}>
      <Show when={props.settings} fallback={<InstallButton />}>
        <section>
          <h2>App</h2>
          <InstallButton />
        </section>
      </Show>
      <dialog
        ref={(el) => {
          guide = el
        }}
        aria-labelledby="install-title"
        onClick={(e) => {
          if (e.target === guide) guide.close()
        }}
      >
        <div class="panel install-guide">
          <div class="handle" />
          <div class="install-steps">
            <h2 id="install-title">Add Habit to your Home Screen</h2>
            <p>Open Habit from its icon to finish setup and use it offline.</p>
            <h3>iPhone or iPad</h3>
            <p>
              In Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. If you see{' '}
              <strong>Open as Web App</strong>, turn it on. Tap <strong>Add</strong>.
            </p>
            <Show when={props.settings}>
              <details>
                <summary>Did Habit open without your data?</summary>
                <p>
                  Return to Habit in Safari. Go to <strong>Settings</strong> → <strong>Export backup</strong>,
                  then tap <strong>Download backup</strong> to save the file in Files.
                </p>
                <p>
                  Open Habit from the Home Screen. Tap <strong>Sync or restore</strong> →{' '}
                  <strong>Import backup file</strong> and select the file. Tap <strong>Check backup</strong>,
                  verify the counts, then tap <strong>Replace and restore</strong>.
                </p>
              </details>
            </Show>
            <h3>Other browsers</h3>
            <p>
              Open the browser menu and look for <strong>Install app</strong> or{' '}
              <strong>Add to Home Screen</strong>. If neither appears, you can keep using Habit here.
            </p>
          </div>
          <button class="primary wide" onClick={() => guide.close()}>
            Done
          </button>
        </div>
      </dialog>
    </Show>
  )
}

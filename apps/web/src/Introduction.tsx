import { Backups } from './Backups'
import { HomeScreen } from './HomeScreen'
import { createSignal, Show } from 'solid-js'
import { SyncActions, SyncActivity, type SyncController } from './Settings'
import './introduction.css'

const benefits = [
  ['goals', 'Set a goal once', 'Goals are recurring rules, like reading 10 pages every day.'],
  ['calendar', 'Know what’s due', 'Tasks show what’s due today or this week. Check them off as you go.'],
  ['progress', 'See your progress', 'Follow your check-ins over time, even offline.'],
]
const prompt =
  'Create my first Habit goals for me. Ask about my routine, suggest up to three daily or weekly check-in goals, and wait for my approval. If I give you access to a Habit CLI paired with edit permission, create the approved goals for me. For example, run habit create-goal --title "Morning walk" --repeat weekly --target 3 --key morning-walk. Use a unique key per goal and reuse it on retries. Help me sync and verify the goals in Habit. Without access, guide me through private pairing with --access edit or manual setup. Never ask me to share codes or secrets.'

export function Introduction(props: {
  sync: SyncController
  finish: (hint: boolean) => Promise<void>
  error: string
}) {
  const sync = props.sync
  const [step, setStep] = createSignal<'welcome' | 'agent' | 'pair'>('welcome')
  const [feedback, setFeedback] = createSignal('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setFeedback('Prompt copied')
    } catch {
      setFeedback('Select the prompt above and copy it manually.')
    }
  }
  function pair() {
    setStep('pair')
    void sync.request()
  }
  return (
    <main class="intro settings-main">
      <div class="intro-body">
        <header>
          <img src="/icon-192.png" alt="" width="88" height="88" />
          <h1 aria-live="polite">
            {step() === 'welcome'
              ? 'Welcome to Habit'
              : step() === 'agent'
                ? 'Create goals with an agent'
                : 'Sync your setup'}
          </h1>
        </header>
        <div class="intro-content">
          <Show when={step() === 'welcome'}>
            {benefits.map(([id, title, detail]) => (
              <div class="benefit">
                <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true">
                  <use href={'#obj-' + id} />
                </svg>
                <div>
                  <h2>{title}</h2>
                  <p>{detail}</p>
                </div>
              </div>
            ))}
          </Show>
          <Show when={step() === 'agent'}>
            <p>
              Paste this prompt into an agent you trust. It can suggest goals and create the ones you approve
              using a paired Habit CLI.
            </p>
            <textarea
              aria-label="Setup prompt"
              readonly
              rows={5}
              value={prompt}
              onFocus={(e) => e.currentTarget.select()}
            />
            <p class="sub">
              No agent is connected. Only the prompt is copied. To allow goal creation, continue to Habit and
              pair the CLI in Settings. Edit access also allows reading your history and editing entries.
            </p>
            <p role="status">{feedback()}</p>
          </Show>
          <Show when={step() === 'pair'}>
            <SyncActivity sync={sync} separateActions />
          </Show>
          <Show when={props.error}>
            <p role="alert">{props.error}</p>
          </Show>
        </div>
      </div>
      <div class="intro-actions">
        <div class="intro-choices" hidden={step() !== 'welcome'}>
          <button class="primary" onClick={() => setStep('agent')}>
            Start fresh
          </button>
          <button class="link" onClick={pair}>
            Sync an existing setup
          </button>
          <Backups sync={sync} intro />
          <HomeScreen />
        </div>
        <Show when={step() === 'agent'}>
          <button class="primary" onClick={() => void copy()}>
            Copy setup prompt
          </button>
          <button class="link" onClick={() => void props.finish(!feedback())}>
            {feedback() ? 'Continue to Habit' : 'Skip and set up manually'}
          </button>
          <button class="link" onClick={() => setStep('welcome')}>
            Back
          </button>
        </Show>
        <Show when={step() === 'pair'}>
          <Show when={!sync.busy()} fallback={<SyncActions sync={sync} />}>
            <Show
              when={sync.current()}
              fallback={
                <>
                  <button class="primary" onClick={pair}>
                    Try again
                  </button>
                  <button class="link" onClick={() => setStep('welcome')}>
                    Back
                  </button>
                </>
              }
            >
              <button class="primary" onClick={() => void props.finish(false)}>
                Continue to Habit
              </button>
            </Show>
          </Show>
        </Show>
      </div>
    </main>
  )
}

import { HomeScreen } from './HomeScreen'
import { createSignal, Show } from 'solid-js'
import { SyncActivity, type SyncController } from './Settings'
import './introduction.css'

const benefits = [
  ['goals', 'Set a goal once', 'Goals are recurring rules, like reading 10 pages every day.'],
  ['calendar', 'Know what’s due', 'Tasks show what’s due today or this week. Check them off as you go.'],
  ['progress', 'See your progress', 'Follow your check-ins over time, even offline.'],
]
const prompt =
  'Help me plan my first Habit goals. Ask about my routine, then suggest up to three small goals with a name, repeat schedule and measurable target. Walk me through entering each in Habit using Create goal. The CLI cannot create goals. A paired CLI with permission can list due tasks and log simple check-ins. Do not run commands, request pairing codes or assume access to my data.'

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
                ? 'Plan with an agent'
                : 'Sync your setup'}
          </h1>
        </header>
        <div class="intro-content">
          <div class="intro-welcome" hidden={step() !== 'welcome'}>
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
            <div class="intro-actions">
              <button class="primary" onClick={() => setStep('agent')}>
                Start fresh
              </button>
              <button class="link" onClick={pair}>
                Sync an existing setup
              </button>
              <HomeScreen />
            </div>
          </div>
          <Show when={step() === 'agent'}>
            <p>
              Paste this prompt into an agent you trust to turn your routine into goals. You’ll add them in
              Habit.
            </p>
            <textarea
              aria-label="Setup prompt"
              readonly
              rows={5}
              value={prompt}
              onFocus={(e) => e.currentTarget.select()}
            />
            <p class="sub">No agent is connected. Only the prompt goes to your clipboard.</p>
            <p role="status">{feedback()}</p>
            <div class="intro-actions">
              <button class="primary" onClick={() => void copy()}>
                Copy setup prompt
              </button>
              <button class="link" onClick={() => void props.finish(!feedback())}>
                {feedback() ? 'Continue to Habit' : 'Skip and set up manually'}
              </button>
              <button class="link" onClick={() => setStep('welcome')}>
                Back
              </button>
            </div>
          </Show>
          <Show when={step() === 'pair'}>
            <SyncActivity sync={sync} />
            <Show when={!sync.busy()}>
              <div class="intro-actions">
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
              </div>
            </Show>
          </Show>
          <Show when={props.error}>
            <p role="alert">{props.error}</p>
          </Show>
        </div>
      </div>
    </main>
  )
}

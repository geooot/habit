import { BackupSheet } from './Backups'
import { AgentPanel } from './AgentPanel'
import { HomeScreen } from './HomeScreen'
import { createSignal, Show } from 'solid-js'
import type { SyncController } from './sync'
import './introduction.css'

const benefits = [
  ['goals', 'Set a goal once', 'Goals are recurring rules, like reading 10 pages every day.'],
  ['calendar', 'Know what’s due', 'Tasks show what’s due today or this week. Check them off as you go.'],
  ['progress', 'See your progress', 'Follow your check-ins over time, even offline.'],
]
export function Introduction(props: {
  sync: SyncController
  finish: (hint: boolean) => Promise<void>
  error: string
}) {
  const sync = props.sync
  const [step, setStep] = createSignal<'welcome' | 'agent'>(
    sync.agent.phase() === 'idle' ? 'welcome' : 'agent',
  )
  const [recovering, setRecovering] = createSignal(false)
  function startFresh() {
    setStep('agent')
    sync.agent.start()
  }
  return (
    <main class="intro settings-main">
      <div class="intro-body">
        <header>
          <Show when={step() === 'welcome'}>
            <img src="/icon-192.png" alt="" width="88" height="88" />
          </Show>
          <h1 aria-live="polite">
            {step() === 'welcome' ? 'Welcome to Habit' : 'Create goals with an agent'}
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
            <AgentPanel sync={sync} setup />
          </Show>
          <Show when={props.error}>
            <p role="alert">{props.error}</p>
          </Show>
        </div>
      </div>
      <div class="intro-actions">
        <div class="intro-choices" hidden={step() !== 'welcome'}>
          <button class="primary" onClick={startFresh}>
            Start fresh
          </button>
          <button class="link" onClick={() => setRecovering(true)}>
            Sync or restore
          </button>
          <HomeScreen />
        </div>
        <Show when={step() === 'agent'}>
          <Show
            when={sync.agent.phase() === 'active' || sync.localCount() > 0}
            fallback={
              <>
                <button
                  class="link"
                  onClick={() => {
                    sync.agent.stop()
                    void props.finish(true)
                  }}
                >
                  Skip and set up manually
                </button>
                <button
                  class="link"
                  onClick={() => {
                    sync.agent.stop()
                    setStep('welcome')
                  }}
                >
                  Back
                </button>
              </>
            }
          >
            <button
              class="primary"
              onClick={() => {
                if (sync.agent.phase() !== 'active') sync.agent.stop()
                void props.finish(false)
              }}
            >
              Continue to Habit
            </button>
          </Show>
        </Show>
      </div>
      <Show when={recovering()}>
        <BackupSheet
          sync={sync}
          initial="choose"
          close={() => setRecovering(false)}
          joined={() => void props.finish(false)}
          joinError={props.error}
        />
      </Show>
    </main>
  )
}

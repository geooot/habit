import { Backups } from './Backups'
import { AgentPanel } from './AgentPanel'
import { HomeScreen } from './HomeScreen'
import { createSignal, Show } from 'solid-js'
import { SyncActions, SyncActivity, type SyncController } from './Settings'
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
  const [step, setStep] = createSignal<'welcome' | 'agent' | 'pair'>(
    sync.agent.phase() === 'idle' ? 'welcome' : 'agent',
  )
  function startFresh() {
    setStep('agent')
    sync.agent.start()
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
            <AgentPanel sync={sync} setup />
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
          <button class="primary" onClick={startFresh}>
            Start fresh
          </button>
          <button class="link" onClick={pair}>
            Sync an existing setup
          </button>
          <Backups sync={sync} intro />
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

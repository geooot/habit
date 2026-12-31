import type { GoalRevision } from '@habit/client'
import { BackupSheet } from './Backups'
import { AgentPanel } from './AgentPanel'
import { HomeScreen } from './HomeScreen'
import { createSignal, For, Show } from 'solid-js'
import type { SyncController } from './sync'
import './introduction.css'

const benefits = [
  ['goals', 'Set a goal once', 'Goals are recurring rules, like reading 10 pages every day.'],
  ['calendar', 'Know what’s due', 'Tasks show what’s due today or this week. Check them off as you go.'],
  ['progress', 'See your progress', 'Follow your check-ins over time, even offline.'],
]
export function Introduction(props: {
  goals: GoalRevision[]
  sync: SyncController
  finish: (hint: boolean) => Promise<void>
  error: string
}) {
  const sync = props.sync
  const [step, setStep] = createSignal<'welcome' | 'agent'>(sync.paired() ? 'agent' : 'welcome')
  const [recovering, setRecovering] = createSignal(false)
  const active = () => step() === 'agent' && sync.agents().length > 0 && sync.busy() !== 'Pairing'
  const goals = () => props.goals.filter((goal) => goal.state !== 'archived')
  function heading() {
    if (step() === 'welcome') return 'Welcome to Habit'
    if (active()) return 'Agent paired'
    if (sync.paired() && !sync.busy()) return 'Setup complete'
    return 'Create goals with an agent'
  }
  function startFresh() {
    setStep('agent')
  }
  return (
    <main class="intro settings-main">
      <div class="intro-body">
        <header>
          <Show when={step() === 'welcome' || active()}>
            <img src="/icon-192.png" alt="" width="88" height="88" />
          </Show>
          <h1 aria-live="polite">{heading()}</h1>
          <Show when={active()}>
            <p class="agent-handoff">
              {goals().length
                ? 'You can keep planning in chat or continue to Habit to see your goals.'
                : 'Switch back to your chat to plan your goals.'}{' '}
              <Show
                when={!sync.current().automatic}
                fallback={goals().length ? '' : 'Come back before access ends to see them here.'}
              >
                Automatic sync is off. Use Sync now in Settings before access ends.
              </Show>
            </p>
          </Show>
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
            <Show when={sync.paired() && sync.busy() !== 'Pairing' && goals().length}>
              <section class="intro-goals" aria-live="polite">
                <h2>{goals().length === 1 ? '1 goal in Habit' : goals().length + ' goals in Habit'}</h2>
                <For each={goals().slice(0, 3)}>
                  {(goal) => (
                    <p>
                      <span aria-hidden="true">{goal.emoji || '🎯'}</span>
                      {goal.title}
                    </p>
                  )}
                </For>
                <Show when={goals().length > 3}>
                  <small>+{goals().length - 3} more</small>
                </Show>
              </section>
            </Show>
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
            when={sync.paired() || sync.localCount() > 0}
            fallback={
              <>
                <button
                  class="link"
                  onClick={() => {
                    if (sync.busy()) sync.cancel()
                    void props.finish(true)
                  }}
                >
                  Skip and set up manually
                </button>
                <button
                  class="link"
                  onClick={() => {
                    if (sync.busy()) sync.cancel()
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
              disabled={!!sync.busy()}
              onClick={() => {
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

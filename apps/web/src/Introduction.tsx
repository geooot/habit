import type { GoalRevision } from '@habit/client'
import { BackupSheet } from './Backups'
import { ConnectionSheet } from './Settings'
import { AgentPanel } from './AgentPanel'
import { HomeScreen } from './HomeScreen'
import { createSignal, For, Show } from 'solid-js'
import type { SyncController } from './sync'
import './introduction.css'

const benefits = [
  ['goals', 'Set your goals', 'Choose what you want to do and how often.'],
  ['calendar', 'Plan your day', 'See what’s due today and this week.'],
  ['progress', 'See your progress', 'Look back at your check-ins, even offline.'],
]
const choices = [
  ['goals', 'Create your own goals', 'Pick a habit and set a schedule, like reading 10 pages every day.'],
  [
    'chat',
    'Get help from your AI agent',
    'Tell your agent about your routine. It can suggest goals and add them to Habit with your approval.',
  ],
]
export function Introduction(props: {
  goals: GoalRevision[]
  sync: SyncController
  finish: () => Promise<void>
  error: string
}) {
  const sync = props.sync
  const [step, setStep] = createSignal<'welcome' | 'setup'>(sync.paired() ? 'setup' : 'welcome')
  const [showAgent, setShowAgent] = createSignal(false)
  const [recovering, setRecovering] = createSignal(false)
  const paired = () => sync.paired() && sync.busy() !== 'Pairing'
  const active = () => paired() && sync.agents().length > 0
  const goals = () => props.goals.filter((goal) => goal.state !== 'archived')
  function heading() {
    if (step() === 'welcome') return 'Welcome to Habit'
    if (active()) return 'Agent paired'
    if (sync.paired() && !sync.busy()) return 'Setup complete'
    return 'How would you like to start?'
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
          <Show when={step() === 'welcome' || !paired()}>
            {(step() === 'welcome' ? benefits : choices).map(([id, title, detail]) => (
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
          <Show when={step() === 'setup' && paired()}>
            <AgentPanel sync={sync} setup />
            <Show when={goals().length}>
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
          <button class="primary" onClick={() => setStep('setup')}>
            Get started
          </button>
          <button class="link" onClick={() => setRecovering(true)}>
            Sync or restore
          </button>
          <HomeScreen />
        </div>
        <Show when={step() === 'setup'}>
          <button class="primary" disabled={!!sync.busy()} onClick={() => void props.finish()}>
            Continue to Habit
          </button>
          <Show when={!sync.paired()}>
            <button class="link" onClick={() => setShowAgent(true)}>
              Set up with your agent
            </button>
            <button class="link" onClick={() => setStep('welcome')}>
              Back
            </button>
          </Show>
        </Show>
      </div>
      <Show when={showAgent() && !paired()}>
        <ConnectionSheet sync={sync} pairing={false} setup close={() => setShowAgent(false)} />
      </Show>
      <Show when={recovering()}>
        <BackupSheet
          sync={sync}
          initial="choose"
          close={() => setRecovering(false)}
          joined={() => void props.finish()}
          joinError={props.error}
        />
      </Show>
    </main>
  )
}

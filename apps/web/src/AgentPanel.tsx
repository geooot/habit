import type { Member } from '@habit/client'
import { createSignal, For, Show } from 'solid-js'
import type { SyncController } from './sync'
import { PairDevice } from './PairDevice'
import { SyncActivity } from './SyncActivity'
import { Icon } from './Icon'

export function deviceAccess(m: Member) {
  const grants = m.device.capabilities
  if (!grants.includes('decrypt')) return 'Encrypted storage'
  if (grants.includes('goals')) return 'Edit goals and entries'
  return grants.includes('entries') ? 'Read and log' : 'Read only'
}

export async function disconnectAgent(sync: SyncController, agent: Member) {
  if (
    confirm(
      `Disconnect ${agent.label}? Any uncollected changes from this agent will be lost. Previously shared data stays on that device.`,
    )
  )
    return sync.revoke(agent.device.deviceId)
}

function localTime(value: string) {
  const date = new Date(value)
  const today = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(undefined, {
    ...(today ? {} : { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  })
}

function AgentSessions(props: { sync: SyncController; setup?: boolean; add: () => void }) {
  const sync = props.sync
  const [notice, setNotice] = createSignal('')
  return (
    <div class="agent-sessions">
      <Show
        when={sync.agents().length}
        fallback={<p role="status">Agent access has ended. Changes already received are saved in Habit.</p>}
      >
        <For each={sync.agents()}>
          {(agent) => {
            const lastSync = () => sync.current().peerSync?.[agent.device.deviceId]
            return (
              <div class="block agent-session">
                <div class="agent-identity">
                  <span class="agent-mark">
                    <Icon name="tick" size={23} />
                  </span>
                  <div>
                    <strong>{agent.label}</strong>
                    <small>{deviceAccess(agent)}</small>
                  </div>
                  <Show when={!props.setup}>
                    <button
                      class="link remove"
                      disabled={!!sync.busy()}
                      onClick={async () => {
                        const revoked = await disconnectAgent(sync, agent)
                        if (revoked !== undefined) setNotice(sync.message())
                      }}
                    >
                      Disconnect
                    </button>
                  </Show>
                </div>
                <dl>
                  <div>
                    <dt>Access ends</dt>
                    <dd>
                      <time datetime={agent.device.expiresAt}>{localTime(agent.device.expiresAt!)}</time>
                    </dd>
                  </div>
                  <Show when={!props.setup}>
                    <div>
                      <dt>Last sync</dt>
                      <dd>{lastSync() ? localTime(lastSync()!) : 'Awaiting first sync'}</dd>
                    </div>
                  </Show>
                </dl>
              </div>
            )
          }}
        </For>
        <Show when={!props.setup}>
          <p class="sub">
            {sync.current().automatic
              ? 'Habit syncs automatically when you return while access is active.'
              : 'Automatic sync is off. Use Sync now beside your agent in Paired devices.'}
          </p>
        </Show>
      </Show>
      <Show when={notice()}>
        <p role="status" class="sub">
          {notice()}
        </p>
      </Show>
      <Show when={!props.setup}>
        <button class="link" disabled={!!sync.busy()} onClick={props.add}>
          <Icon name="plus" size={18} />
          {sync.agents().length ? 'Pair another agent' : 'Pair an agent'}
        </button>
      </Show>
    </div>
  )
}

export function AgentPanel(props: { sync: SyncController; setup?: boolean }) {
  const sync = props.sync
  const [feedback, setFeedback] = createSignal('')
  const [view, setView] = createSignal<'sessions' | 'prompt' | 'code'>(
    sync.agents().length || (props.setup && sync.paired()) ? 'sessions' : 'prompt',
  )
  const [error, setError] = createSignal('')
  const request = props.setup
    ? 'Ask about my routine and help me plan achievable goals. Show me the plan before making changes.'
    : 'Ask how you can help with my goals and check-ins. Confirm changes with me first.'
  const prompt = `Follow the instructions at ${location.origin}/llms.txt to pair as a temporary Habit device. Use the bundled Node.js CLI from ${location.origin}/habit.mjs in a private temporary directory. Run pair with --kind agent --background directly, without nohup or shell backgrounding. Show me only the device code from the JSON response. I’ll review permissions and approve in Habit. No terminal input is needed. ${request} Run sync --owner after each batch. Keep going while edits are queued. Only say they arrived once my device confirms. If edits are still queued when we wrap up or access is nearly over, remind me once to open Habit before access ends. Keep this profile for follow-up edits until I disconnect or access expires.`
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setFeedback('Prompt copied')
    } catch {
      setFeedback('Select and copy manually')
    }
  }
  return (
    <Show when={sync.busy() !== 'Pairing'} fallback={<SyncActivity sync={sync} inSheet={!props.setup} />}>
      <Show
        when={view() !== 'sessions'}
        fallback={
          <AgentSessions
            sync={sync}
            setup={props.setup}
            add={() => {
              setFeedback('')
              setError('')
              setView('prompt')
            }}
          />
        }
      >
        <Show
          when={view() === 'code'}
          fallback={
            <div class="block box agent-panel">
              <p>
                Paste this prompt into a trusted agent with a terminal and Node.js 24 or later. Return here
                with its device code.
              </p>
              <textarea
                aria-label="Setup prompt"
                readonly
                rows={5}
                spellcheck={false}
                value={prompt}
                onFocus={(e) => e.currentTarget.select()}
              />
              <small>
                Pairing shares a local copy of your history, including notes. Expiry stops future sync. It
                cannot erase copies.
              </small>
              <button class="primary" aria-live="polite" onClick={copy}>
                {feedback() || 'Copy setup prompt'}
              </button>
              <button
                class="link"
                onClick={() => {
                  setError('')
                  setView('code')
                }}
              >
                I have a code
              </button>
              <Show when={sync.agents().length}>
                <button class="link" onClick={() => setView('sessions')}>
                  Back to paired agents
                </button>
              </Show>
            </div>
          }
        >
          <PairDevice sync={sync} agent paired={() => setView('sessions')} setError={setError} />
          <Show when={error()}>
            <p role="alert">{error()}</p>
          </Show>
          <button class="link" onClick={() => setView('prompt')}>
            Show setup prompt
          </button>
        </Show>
      </Show>
    </Show>
  )
}

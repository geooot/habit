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
  const [disconnected, setDisconnected] = createSignal<string>()
  const notice = () => {
    const result = sync.notice()
    return result && result.id === disconnected() ? result.text : undefined
  }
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
                        if (revoked !== undefined) setDisconnected(agent.device.deviceId)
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
          <p class="sub">Habit syncs automatically when you return while access is active.</p>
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
  const panel = props.setup ? 'Set up with your agent' : 'Settings → Agent access'
  const prompt = `Follow the instructions at ${location.origin}/llms.txt to pair as a temporary Habit device. Use the bundled Node.js CLI from ${location.origin}/habit.mjs in a private temporary directory. Run pair --kind agent in the foreground in a persistent terminal. As soon as the first JSON line arrives, introduce my Habit pairing code and put the code alone in a code block. Explain where to enter it in Habit (${panel} → I have a code → Review device) and ask me to check the permissions and tap Approve agent. Do not display any other JSON fields. Keep the command running through approval and check the final result. No terminal input is needed. ${request} Run sync --owner after each batch. Keep going while edits are queued. Only say they arrived once my device confirms. If edits are still queued when we wrap up or access is nearly over, remind me once to open Habit before access ends. Keep this profile for follow-up edits until I disconnect or access expires.`
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      setFeedback('Prompt copied')
    } catch {
      setFeedback('Select and copy manually')
    }
  }
  return (
    <Show when={sync.busy() !== 'Pairing'} fallback={<SyncActivity sync={sync} />}>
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
                Your agent gets a copy of your history, including notes. When access ends, syncing stops but
                the agent keeps its copy.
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

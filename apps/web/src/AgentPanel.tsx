import { createSignal, Show } from 'solid-js'
import type { SyncController } from './sync'

function AgentPrompt(props: { code: string; setup?: boolean }) {
  const [feedback, setFeedback] = createSignal('')
  const request = props.setup
    ? 'Ask about my routine and what I want to achieve. If I’m unsure, suggest up to three achievable goals. If I have specific goals in mind, help me set up as many as I want. Choose a distinct, relevant emoji for each unless I specify otherwise. Show me the plan and wait for my approval before creating goals. Verify them in Habit and ask if I want refinements before disconnecting.'
    : 'Ask how you can help with my goals and check-ins. Get my approval before making changes.'
  const prompt =
    () => `Follow the instructions in ${location.origin}/llms.txt. Connect now to my open Habit browser via Streamable HTTP MCP using this temporary pairing code.

MCP endpoint: ${location.origin}/mcp
Authorization: Bearer ${props.code}

Send this header only to that endpoint. Never repeat the code in replies or save it in files. Start the connection and wait for me to approve it in Habit. ${request}`
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt())
      setFeedback('Prompt copied')
    } catch {
      setFeedback('Select the prompt above and copy it manually.')
    }
  }
  return (
    <>
      <p>Paste this prompt into a trusted agent. Keep Habit open and approve the connection here.</p>
      <textarea
        aria-label="Setup prompt"
        readonly
        rows={5}
        spellcheck={false}
        value={prompt()}
        onFocus={(e) => e.currentTarget.select()}
      />
      <small>
        The prompt contains a private pairing code that may stay in chat history. Approve within 5 minutes.
        The code works for one session.
      </small>
      <button class="primary" onClick={() => void copy()}>
        Copy setup prompt
      </button>
      <Show when={feedback()}>
        <p role="status">{feedback()}</p>
      </Show>
      <Show when={!props.setup}>
        <details>
          <summary>Manual MCP setup</summary>
          <code aria-label="MCP endpoint">{location.origin}/mcp</code>
          <label>
            Bearer token
            <input readonly value={props.code} onFocus={(e) => e.currentTarget.select()} />
          </label>
        </details>
      </Show>
    </>
  )
}

export function AgentPanel(props: { sync: SyncController; setup?: boolean }) {
  const agent = props.sync.agent
  return (
    <div class="block box agent-panel">
      <Show when={agent.phase() === 'idle' || agent.phase() === 'ended'}>
        <Show when={agent.phase() === 'ended'}>
          <p role="status">Connection ended or expired. Check that the Habit server is online.</p>
        </Show>
        <p>Give a trusted MCP agent temporary access to goals and check-ins in this browser.</p>
        <button
          class="primary"
          onClick={() => {
            agent.start()
          }}
        >
          Get pairing code
        </button>
      </Show>
      <Show when={agent.phase() === 'connecting' || agent.phase() === 'approving'}>
        <p role="status">Connecting…</p>
      </Show>
      <Show when={agent.phase() === 'waiting' && agent.code()}>
        {(code) => <AgentPrompt code={code()} setup={props.setup} />}
      </Show>
      <Show when={agent.phase() === 'review'}>
        <h2>Allow this agent?</h2>
        <p>
          The client identifies itself as{' '}
          <strong>
            <bdi>{agent.client()}</bdi>
          </strong>
          . Only approve if you just connected it.
        </p>
        <p>
          It can read goals and task progress, create or edit goals and log check-ins and measurements for 30
          minutes. The Habit server can see requests and results.
        </p>
        <button class="primary" onClick={agent.approve}>
          Approve agent
        </button>
      </Show>
      <Show when={agent.phase() === 'active'}>
        <h2>Agent connected</h2>
        <p>
          Keep this tab open. Changes appear in Day. You can disconnect here or above the navigation bar.
          Access ends when you close this tab or after 30 minutes.
        </p>
      </Show>
      <Show
        when={
          agent.phase() !== 'idle' &&
          agent.phase() !== 'ended' &&
          (!props.setup || agent.phase() === 'active' || agent.phase() === 'review')
        }
      >
        <button class="link" onClick={agent.stop}>
          {agent.phase() === 'active'
            ? 'Disconnect agent'
            : agent.phase() === 'review'
              ? 'Deny access'
              : 'Cancel'}
        </button>
      </Show>
    </div>
  )
}

import type { AgentCredential } from './storage'
import { createSignal } from 'solid-js'
import { ActionError, type snapshotActions } from '@habit/client/actions'
import { tools, summary } from '@habit/client/tools'

type Local = ReturnType<typeof snapshotActions>

export async function executeTool(name: string, args: unknown, local: (date?: string) => Local) {
  switch (name) {
    case 'habit_goals':
      return local(tools.habit_goals.inputSchema.parse(args).date).goals()
    case 'habit_due': {
      const { daily, weekly, ...status } = local(tools.habit_due.inputSchema.parse(args).date).due()
      return { ...status, daily: daily.map(summary), weekly: weekly.map(summary) }
    }
    case 'habit_create_goal': {
      const goal = tools.habit_create_goal.inputSchema.parse(args)
      return local(goal.date).create(goal)
    }
    case 'habit_update_goal':
      return local().update(tools.habit_update_goal.inputSchema.parse(args))
    case 'habit_log': {
      const input = tools.habit_log.inputSchema.parse(args)
      return local(input.date).log(input)
    }
    default:
      throw new ActionError('unknown_tool', 'Unknown tool')
  }
}

type Phase =
  | 'idle'
  | 'connecting'
  | 'waiting'
  | 'review'
  | 'approving'
  | 'active'
  | 'ended'
  | 'reconnecting'
  | 'elsewhere'

export function agentSession(
  store: {
    agentCredential?: AgentCredential
    rememberAgent: (credential?: AgentCredential) => Promise<void>
  },
  execute: (name: string, args: unknown, active: () => boolean) => Promise<unknown>,
) {
  const [phase, setPhase] = createSignal<Phase>('idle')
  const [code, setCode] = createSignal('')
  const [client, setClient] = createSignal('')
  let credential = store.agentCredential
  let expiration: number | undefined
  let saving = Promise.resolve()
  function remember(next?: AgentCredential) {
    credential = next
    clearTimeout(expiration)
    if (next) expiration = window.setTimeout(end, Math.max(0, next.expires - Date.now()))
    saving = saving.catch(() => {}).then(() => store.rememberAgent(next))
    return saving
  }
  function end() {
    stop()
    setPhase('ended')
  }
  let socket: WebSocket | undefined
  let timer: number | undefined
  let retry = 1000
  function detach() {
    clearTimeout(timer)
    const old = socket
    socket = undefined
    old?.close()
  }
  function stop() {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'stop' }))
    detach()
    if (credential) void remember().catch(() => {})
    setCode('')
    setClient('')
    setPhase('idle')
  }
  function connect() {
    if (socket) return
    const resume = credential?.secret
    setPhase(resume ? 'reconnecting' : 'connecting')
    const path = resume ? '/signal/agent/resume' : '/signal/agent'
    const ws = new WebSocket(new URL(path, location.origin.replace(/^http/, 'ws')))
    socket = ws
    // A suspended tab can resume with buffered calls before its expiry timer fires.
    const active = () =>
      socket === ws &&
      ws.readyState === WebSocket.OPEN &&
      phase() === 'active' &&
      !!credential &&
      credential.expires > Date.now()
    timer = window.setTimeout(() => ws.close(), 12000)
    ws.onopen = () => {
      if (socket === ws && resume) ws.send(resume)
    }
    ws.onclose = (event) => {
      if (socket !== ws) return
      detach()
      if (event.code === 4000 || !credential) {
        end()
      } else if (event.code === 4001) {
        setPhase('elsewhere')
      } else {
        setPhase('reconnecting')
        timer = window.setTimeout(connect, retry)
        retry = Math.min(retry * 2, 15000)
      }
    }
    ws.onmessage = async (event) => {
      if (socket !== ws) return
      try {
        clearTimeout(timer)
        retry = 1000
        const msg = JSON.parse(event.data)
        if (msg.type === 'code' && /^[\w-]{32}$/.test(msg.code) && /^[\w-]{43}$/.test(msg.secret)) {
          if (!resume) {
            await remember({ secret: msg.secret, approved: false, expires: Date.now() + 1_800_000 })
            if (socket !== ws) return
          }
          setCode(msg.code)
          setPhase('waiting')
        } else if (msg.type === 'review' && credential) {
          setCode('')
          setClient(String(msg.client || 'MCP client').slice(0, 64))
          setPhase('review')
        } else if (msg.type === 'connected' && credential?.approved) {
          setPhase('active')
        } else if (msg.type === 'call' && active()) {
          const response = { type: 'result', id: msg.id }
          let payload: string
          try {
            const data = await execute(msg.name, msg.args, active)
            payload = JSON.stringify({ ...response, data })
            if (new TextEncoder().encode(payload).length > 65536)
              payload = JSON.stringify({ ...response, error: 'result_too_large' })
          } catch (error) {
            payload = JSON.stringify({
              ...response,
              error: error instanceof ActionError ? error.code : 'operation_failed',
            })
          }
          if (active()) ws.send(payload)
        } else throw new Error('Unexpected agent message')
      } catch {
        if (socket !== ws) return
        end()
      }
    }
  }
  function resume() {
    if (!credential || socket || phase() === 'elsewhere') return
    if (credential.expires <= Date.now()) return end()
    clearTimeout(timer)
    connect()
  }
  window.addEventListener('pagehide', detach)
  window.addEventListener('pageshow', resume)
  window.addEventListener('online', resume)
  window.addEventListener('focus', resume)
  if (credential) expiration = window.setTimeout(end, Math.max(0, credential.expires - Date.now()))
  resume()
  return {
    phase,
    code,
    client,
    start: connect,
    stop,
    async approve() {
      const ws = socket
      if (!credential || phase() !== 'review' || ws?.readyState !== WebSocket.OPEN) return
      if (credential.expires <= Date.now()) return end()
      setPhase('approving')
      try {
        await remember({ ...credential, approved: true, expires: Date.now() + 1_800_000 })
        if (socket === ws) ws.send(JSON.stringify({ type: 'approve' }))
      } catch {
        if (socket === ws) end()
      }
    },
  }
}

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

type Phase = 'idle' | 'connecting' | 'waiting' | 'review' | 'approving' | 'active' | 'ended'

export function agentSession(
  execute: (name: string, args: unknown, active: () => boolean) => Promise<unknown>,
) {
  const [phase, setPhase] = createSignal<Phase>('idle')
  const [code, setCode] = createSignal('')
  const [client, setClient] = createSignal('')
  let socket: WebSocket | undefined
  function stop() {
    const old = socket
    socket = undefined
    old?.close()
    setCode('')
    setClient('')
    setPhase('idle')
  }
  function start() {
    stop()
    setPhase('connecting')
    const ws = new WebSocket(new URL('/signal/agent', location.origin.replace(/^http/, 'ws')))
    socket = ws
    const active = () => socket === ws && ws.readyState === WebSocket.OPEN && phase() === 'active'
    function ended() {
      if (socket !== ws) return
      stop()
      setPhase('ended')
    }
    const timer = window.setTimeout(ended, 12000)
    ws.onclose = ws.onerror = () => {
      clearTimeout(timer)
      ended()
    }
    ws.onmessage = async (event) => {
      if (socket !== ws) return
      try {
        const msg = JSON.parse(event.data)
        if (msg.type === 'code' && phase() === 'connecting' && /^[\w-]{32}$/.test(msg.code)) {
          clearTimeout(timer)
          setCode(msg.code)
          setPhase('waiting')
        } else if (msg.type === 'review' && phase() === 'waiting') {
          setCode('')
          setClient(String(msg.client || 'MCP client').slice(0, 64))
          setPhase('review')
        } else if (msg.type === 'connected' && phase() === 'approving') {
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
        } else ended()
      } catch {
        ended()
      }
    }
  }
  window.addEventListener('pagehide', stop)
  return {
    phase,
    code,
    client,
    start,
    stop,
    approve() {
      if (phase() !== 'review' || socket?.readyState !== WebSocket.OPEN) return
      setPhase('approving')
      socket.send(JSON.stringify({ type: 'approve' }))
    },
  }
}

import { createSignal, Show } from 'solid-js'
import { PairingScanner } from './PairingQR'
import type { SyncController } from './sync'
import type { Member } from '@habit/client'

export function PairDevice(props: {
  sync: SyncController
  storage?: boolean
  agent?: boolean
  paired?: (device: Member) => void
  joined?: () => void
  setError?: (message: string) => void
}) {
  const sync = props.sync
  const [input, setInput] = createSignal('')
  const [scanning, setScanning] = createSignal(false)
  async function review(code: string) {
    props.setError?.('')
    setInput(code)
    const device = await sync.pair(code, props.storage, props.agent)
    if (device) {
      setInput('')
      props.paired?.(device)
    } else props.setError?.(sync.message())
  }
  return (
    <>
      <form
        class={props.storage ? 'storage-code' : 'block box'}
        onSubmit={(e) => {
          e.preventDefault()
          void review(input())
        }}
      >
        <button
          class="ghost scan-code"
          type="button"
          disabled={!!sync.busy()}
          onClick={() => setScanning(true)}
        >
          <svg
            aria-hidden="true"
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linejoin="round"
            stroke-linecap="round"
          >
            <path d="M3 7V4a1 1 0 0 1 1-1h3m10 0h3a1 1 0 0 1 1 1v3m0 10v3a1 1 0 0 1-1 1h-3M7 21H4a1 1 0 0 1-1-1v-3M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14h1v1h2v2m-3 0h.1" />
          </svg>
          Scan QR code
        </button>
        <label>
          {props.storage ? 'Storage peer code' : 'Device code'}
          <input
            autocapitalize="off"
            autocomplete="off"
            spellcheck={false}
            disabled={!!sync.busy()}
            required
            placeholder="Code from the other device"
            value={input()}
            onInput={(e) => {
              props.setError?.('')
              setInput(e.currentTarget.value)
            }}
          />
        </label>
        <button class="primary pair-manual" disabled={!!sync.busy() || !input().trim()}>
          {sync.busy() === 'Pairing'
            ? 'Connecting…'
            : props.storage
              ? 'Review storage peer'
              : 'Review device'}
        </button>

        <Show when={!props.storage && !props.agent && sync.canJoin()}>
          <button
            class="link wide"
            disabled={!!sync.busy()}
            type="button"
            onClick={async () => {
              if (await sync.request()) props.joined?.()
              else props.setError?.(sync.message())
            }}
          >
            Join an existing account
          </button>
        </Show>
      </form>
      <Show when={scanning()}>
        <PairingScanner
          close={() => setScanning(false)}
          found={(code) => {
            setScanning(false)
            review(code)
          }}
        />
      </Show>
    </>
  )
}

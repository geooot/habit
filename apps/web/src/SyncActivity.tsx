import { Show } from 'solid-js'
import type { SyncController } from './sync'
import { DeviceCode } from './PairingQR'

const access = {
  sync: 'Sync only. Can store and forward encrypted changes without reading your habits.',
  read: 'Can read your full history, including notes.',
  log: 'Can read your full history and log or edit entries.',
  edit: 'Can read your full history, edit goals and log entries.',
}

export function SyncActivity(props: { sync: SyncController; inSheet?: boolean }) {
  const sync = props.sync
  return (
    <>
      <Show when={sync.busy()}>
        <div class="block box sync-action" role="status">
          <strong>{sync.busy()}</strong>
          <Show when={sync.code() && !sync.approval()}>
            <DeviceCode code={sync.code()} />
          </Show>
          <Show when={sync.approval()}>
            {(details) => (
              <>
                <h2>{sync.code() ? 'Join account' : details().label}</h2>
                <p>{access[details().access]}</p>
                <p>Only approve if both devices show this exact text.</p>
                <code aria-label="Verification">{details().comparison}</code>

                <button
                  class="primary"
                  disabled={sync.approval()?.approved}
                  onClick={() => sync.decide(true)}
                >
                  {sync.approval()?.approved ? 'Pairing…' : 'Match and approve'}
                </button>
              </>
            )}
          </Show>
          <Show
            when={
              !props.inSheet && ['Listening', 'Syncing', 'Pairing', 'Waiting for owner'].includes(sync.busy())
            }
          >
            <button class="link" onClick={sync.cancel}>
              Cancel
            </button>
          </Show>
        </div>
      </Show>
      <Show when={sync.message()}>
        <p role="status" class="sync-message">
          {sync.message()}
        </p>
      </Show>
    </>
  )
}

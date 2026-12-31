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
  let duration: HTMLSelectElement | undefined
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
                <Show when={details().durationMinutes}>
                  {(requested) => (
                    <label>
                      {details().kind === 'agent' ? 'Agent access' : 'Device access'}
                      <select
                        ref={(el) => {
                          duration = el
                        }}
                        disabled={details().approved}
                      >
                        {[requested(), ...[60, 30, 15, 5].filter((n) => n < requested())].map((n) => (
                          <option value={n}>{n} min</option>
                        ))}
                      </select>
                      <small>Access expires after pairing. Previously shared data stays on the device.</small>
                    </label>
                  )}
                </Show>
                <Show
                  when={details().kind !== 'agent'}
                  fallback={<p>Approve only if you requested this agent and trust it with your history.</p>}
                >
                  <p>Only approve if both devices show this exact text.</p>
                  <code aria-label="Verification">{details().comparison}</code>
                </Show>

                <button
                  class="primary"
                  disabled={sync.approval()?.approved}
                  onClick={() =>
                    sync.decide(
                      true,
                      details().durationMinutes && duration ? Number(duration.value) : undefined,
                    )
                  }
                >
                  {sync.approval()?.approved
                    ? 'Pairing…'
                    : details().kind === 'agent'
                      ? 'Approve agent'
                      : 'Match and approve'}
                </button>
              </>
            )}
          </Show>
          <Show when={!props.inSheet && ['Syncing', 'Pairing', 'Waiting for owner'].includes(sync.busy())}>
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

import { PairDevice } from './PairDevice'
import { StorageSetup } from './StorageSetup'
import { Backups, BackupSheet } from './Backups'
import { AgentPanel } from './AgentPanel'
import { createSignal, For, onSettled, Show } from 'solid-js'
import type { Member } from '@habit/client'
import type { SyncController } from './sync'
import { DeviceCode } from './PairingQR'
import { Icon } from './Icon'
import './settings.css'
export type { SyncController }

const access = {
  sync: 'Sync only. Can store and forward encrypted changes without reading your habits.',
  read: 'Can read your full history, including notes.',
  log: 'Can read your full history and log or edit entries.',
  edit: 'Can read your full history, edit goals and log entries.',
}

export function SyncActions(props: { sync: SyncController }) {
  const sync = props.sync
  return (
    <>
      <Show when={sync.approval()}>
        <button class="primary" onClick={() => sync.decide(true)}>
          Match and approve
        </button>
      </Show>
      <Show when={['Listening', 'Syncing', 'Pairing', 'Waiting for owner'].includes(sync.busy())}>
        <button class="link" onClick={sync.cancel}>
          Cancel
        </button>
      </Show>
    </>
  )
}

export function SyncActivity(props: { sync: SyncController; separateActions?: boolean }) {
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
              </>
            )}
          </Show>
          <Show when={!props.separateActions}>
            <SyncActions sync={sync} />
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

function ConnectionSheet(props: { sync: SyncController; pairing: boolean; close: () => void }) {
  const sync = props.sync
  const [error, setError] = createSignal('')
  let dialog!: HTMLDialogElement
  onSettled(() => {
    dialog.showModal()
  })
  function close() {
    if (props.pairing && sync.busy()) sync.cancel()
    props.close()
  }
  return (
    <dialog
      ref={(el) => {
        dialog = el
      }}
      aria-labelledby="connection-title"
      onClose={close}
      onClick={(event) => {
        if (event.target === dialog) dialog.close()
      }}
    >
      <div class="panel backup-panel connection-panel">
        <div class="handle" />
        <div class="split">
          <h2 id="connection-title">{props.pairing ? 'Pair a device' : 'Agent access'}</h2>
          <button class="link" aria-label="Close" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <div class="backup-body">
          <Show when={props.pairing} fallback={<AgentPanel sync={sync} />}>
            <Show when={!sync.busy()} fallback={<SyncActivity sync={sync} />}>
              <PairDevice
                sync={sync}
                paired={() => dialog.close()}
                joined={() => dialog.close()}
                failed={setError}
              />
              <Show when={error()}>
                <p role="alert">{error()}</p>
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </dialog>
  )
}

export function Settings(props: { sync: SyncController }) {
  const sync = props.sync
  const [setup, setSetup] = createSignal<'storage' | 'key' | 'pair' | 'agent'>()
  const profile = () => sync.current()?.profile
  const owner = () => profile()?.ownerId === profile()?.deviceId
  const others = () =>
    profile()?.members.filter((m) => !m.device.revokedAt && m.device.deviceId !== profile()?.deviceId) ?? []
  const group = (read: boolean) => others().filter((m) => m.device.capabilities.includes('decrypt') === read)
  function row(m: Member) {
    const canRead = m.device.capabilities.includes('decrypt')
    return (
      <div class="device-row">
        <div class="split">
          <div>
            <strong>{m.label}</strong>
            <Show when={canRead && sync.current()?.automatic}>
              <Show
                when={sync.connected().includes(m.device.deviceId)}
                fallback={<small>Not connected</small>}
              >
                <small class="live-device">Connected</small>
              </Show>
            </Show>
            <small>
              {canRead
                ? m.device.capabilities.includes('goals')
                  ? 'Edit goals and entries'
                  : m.device.capabilities.includes('entries')
                    ? 'Read and log'
                    : 'Read only'
                : 'Encrypted storage'}
            </small>
          </div>
          <button class="link" disabled={!!sync.busy()} onClick={() => void sync.sync(m.device.deviceId)}>
            Sync now
          </button>
        </div>
        <div class="split">
          <small>{m.device.deviceId.slice(0, 8)}</small>
          <Show when={owner()}>
            <button
              class="link remove"
              disabled={!!sync.busy()}
              onClick={() => {
                if (
                  confirm(
                    'Revoke ' +
                      m.label +
                      '? Existing copies cannot be erased. Sync the remaining devices to apply this change.',
                  )
                )
                  void sync.revoke(m.device.deviceId)
              }}
            >
              Revoke
            </button>
          </Show>
        </div>
      </div>
    )
  }
  return (
    <main class="settings-main">
      <div class="head">
        <h1>Settings</h1>
      </div>
      <div class="pad panes settings-layout">
        <div>
          <section>
            <h2>Device sync</h2>
            <div class="block box sync-status">
              <div>
                <strong>{sync.status()}</strong>
                <small>{profile() ? 'End-to-end encrypted' : 'Encrypted locally on this device'}</small>
              </div>
              <Show when={profile()}>
                <label class="split">
                  Automatic sync
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!!sync.current()?.automatic}
                    disabled={!!sync.busy()}
                    onChange={(e) => void sync.automatic(e.currentTarget.checked)}
                  />
                </label>
                <small>
                  Keep Habit open on both devices for live updates. Offline edits sync when you reconnect.
                  Storage devices are checked after edits and on return.
                </small>
              </Show>
            </div>
            <Show when={setup() !== 'storage' && setup() !== 'pair'}>
              <SyncActivity sync={sync} />
            </Show>
            <Show when={sync.unreadable()}>
              <p role="alert" class="sync-message">
                {sync.unreadable()} updates could not be verified and are excluded from progress.
              </p>
            </Show>
          </section>
          <section>
            <h2>Connections</h2>
            <div class="block settings-list">
              <Show when={owner()}>
                <button disabled={!!sync.busy()} onClick={() => setSetup('pair')}>
                  Pair a device <Icon name="next" size={18} />
                </button>
              </Show>
              <button disabled={!!sync.busy()} onClick={() => setSetup('storage')}>
                Storage peers <Icon name="next" size={18} />
              </button>
              <Show when={owner()}>
                <button onClick={() => setSetup('agent')}>
                  Agent access
                  <Show when={sync.agent.phase() === 'active'}>
                    <small class="live-device">Connected</small>
                  </Show>
                  <Icon name="next" size={18} />
                </button>
              </Show>
            </div>
            <Show when={group(false).length}>
              <div class="block box">
                <For each={group(false)}>{row}</For>
              </div>
            </Show>
          </section>
          <Show when={profile()}>
            {(p) => (
              <section>
                <h2>Paired devices</h2>
                <div class="block box">
                  <details>
                    <summary>This device</summary>
                    <small>
                      {owner() ? 'Owner' : 'Can edit goals and entries'} · {p().deviceId}
                    </small>
                  </details>
                  <Show
                    when={
                      group(true).some((m) => !sync.connected().includes(m.device.deviceId)) ||
                      group(false).length
                    }
                  >
                    <small>For manual sync, listen here and tap Sync now on the other device.</small>
                    <button class="link" disabled={!!sync.busy()} onClick={() => void sync.listen()}>
                      Listen for a connection
                    </button>
                  </Show>
                  <For each={group(true)}>{row}</For>
                </div>
              </section>
            )}
          </Show>
        </div>
        <div>
          <section>
            <Backups sync={sync} />
          </section>

          <p class="sub">
            Experimental sync · Keep a trusted copy. Clearing site data removes this browser’s keys.
          </p>
        </div>
      </div>
      <Show when={setup() === 'pair' || setup() === 'agent'}>
        <ConnectionSheet sync={sync} pairing={setup() === 'pair'} close={() => setSetup(undefined)} />
      </Show>
      <Show when={setup() === 'storage'}>
        <StorageSetup sync={sync} close={(key) => setSetup(key ? 'key' : undefined)} />
      </Show>
      <Show when={setup() === 'key'}>
        <BackupSheet sync={sync} initial="key" close={() => setSetup(undefined)} />
      </Show>
    </main>
  )
}

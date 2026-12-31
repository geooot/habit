import { HomeScreen } from './HomeScreen'
import { PairDevice } from './PairDevice'
import { StorageSetup } from './StorageSetup'
import { Backups, BackupSheet } from './Backups'
import { AgentPanel, deviceAccess, disconnectAgent } from './AgentPanel'
import { createSignal, For, onSettled, Show } from 'solid-js'
import type { Member } from '@habit/client'
import type { SyncController } from './sync'
import { SyncActivity } from './SyncActivity'
import { Icon } from './Icon'
import './settings.css'
export type { SyncController }

export function ConnectionSheet(props: {
  sync: SyncController
  pairing: boolean
  setup?: boolean
  close: () => void
}) {
  const sync = props.sync
  const [error, setError] = createSignal('')
  let dialog!: HTMLDialogElement
  onSettled(() => {
    dialog.showModal()
  })
  function close() {
    if (sync.busy() === 'Pairing' || (props.pairing && sync.busy())) sync.cancel()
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
      <div class="panel backup-panel connection-panel connection-sheet">
        <div class="handle" />
        <div class="split">
          <h2 id="connection-title">{props.pairing ? 'Pair a device' : 'Agent access'}</h2>
          <button class="link" aria-label="Close" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <div class="backup-body">
          <Show when={props.pairing} fallback={<AgentPanel sync={sync} setup={props.setup} />}>
            <Show
              when={!sync.approval() && sync.busy() !== 'Waiting for owner'}
              fallback={<SyncActivity sync={sync} inSheet />}
            >
              <PairDevice
                sync={sync}
                paired={() => dialog.close()}
                joined={() => dialog.close()}
                setError={setError}
              />
              <Show when={error() && !sync.busy()}>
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
    const lastSync = () => sync.current()?.peerSync?.[m.device.deviceId]
    const canRead = m.device.capabilities.includes('decrypt')
    return (
      <div class="device-row">
        <div class="split">
          <div>
            <strong>{m.label}</strong>
            <Show when={m.device.expiresAt}>
              <small>
                {m.device.kind === 'agent' ? 'Agent · ' : ''}Expires{' '}
                {new Date(m.device.expiresAt!).toLocaleString()}
              </small>
            </Show>
            <Show when={sync.current()?.mailbox?.waiting.includes(m.device.deviceId)}>
              <small>Awaiting receipt</small>
            </Show>
            <small>{deviceAccess(m)}</small>
            <Show when={!canRead || lastSync()}>
              <small>
                {lastSync() ? 'Last sync ' + new Date(lastSync()!).toLocaleString() : 'No recorded sync'}
              </small>
            </Show>
          </div>
          <button class="link" disabled={!!sync.busy()} onClick={() => void sync.sync(m.device.deviceId)}>
            {sync.syncing() === m.device.deviceId ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
        <div class="split">
          <small>{m.device.deviceId.slice(0, 8)}</small>
          <Show when={owner()}>
            <button
              class="link remove"
              disabled={!!sync.busy()}
              onClick={() => {
                if (m.device.kind === 'agent') return void disconnectAgent(sync, m)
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
          <HomeScreen settings />
          <section>
            <h2>Device sync</h2>
            <div class="block box sync-status">
              <div>
                <strong>{sync.status()}</strong>
                <small>{sync.paired() ? 'End-to-end encrypted' : 'Encrypted locally on this device'}</small>
              </div>
              <Show when={sync.paired()}>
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
                  {sync.current().automatic
                    ? 'Habit syncs while open and when you return.'
                    : 'Use Sync now beside a paired device to share changes.'}
                </small>
              </Show>
            </div>
            <Show when={setup() !== 'storage' && setup() !== 'pair' && setup() !== 'agent'}>
              <SyncActivity sync={sync} />
            </Show>
            <Show when={sync.unmatched().length}>
              <details class="sync-message">
                <summary>View unmatched offline check-ins</summary>
                <p>
                  These check-ins used different goal rules for the same period. They remain on this device
                  but are excluded from progress and backups. Copy the details before replacing your data.
                </p>
                <For each={sync.unmatched()}>
                  {(entry) => <p style="overflow-wrap:anywhere">{JSON.stringify(entry)}</p>}
                </For>
              </details>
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
                <button disabled={!!sync.busy()} onClick={() => setSetup('agent')}>
                  Agent access
                  <Show when={sync.agents().length}>
                    <small class="live-device">Paired</small>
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

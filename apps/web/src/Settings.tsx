import { PairDevice } from './PairDevice'
import { StorageSetup } from './StorageSetup'
import { Backups, BackupSheet } from './Backups'
import { AgentPanel } from './AgentPanel'
import { createSignal, For, Show } from 'solid-js'
import type { Member } from '@habit/client'
import type { SyncController } from './sync'
import { DeviceCode } from './PairingQR'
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

export function Settings(props: { sync: SyncController }) {
  const sync = props.sync
  const [setup, setSetup] = createSignal<'storage' | 'key'>()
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
      <div class="pad panes">
        <div>
          <div class="block box sync-status">
            <h2>Device sync</h2>
            <p>{sync.status()}</p>
            <small>{profile() ? 'End-to-end encrypted' : 'Encrypted locally on this device'}</small>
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
          <Show when={setup() !== 'storage'}>
            <SyncActivity sync={sync} />
          </Show>
          <Backups sync={sync} />
          <Show when={sync.unreadable()}>
            <p role="alert" class="sync-message">
              {sync.unreadable()} updates could not be verified and are excluded from progress.
            </p>
          </Show>
        </div>
        <div>
          <Show when={owner()}>
            <h2 class="section">Agent access</h2>
            <AgentPanel sync={sync} />
            <h2 class="section">Pair a device</h2>
            <PairDevice sync={sync} />
          </Show>
          <Show when={profile()}>
            {(p) => (
              <>
                <h2 class="section">Paired devices</h2>
                <div class="block box">
                  <strong>This device</strong>
                  <small>
                    {owner() ? 'Owner' : 'Can edit goals and entries'} · {p().deviceId}
                  </small>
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
              </>
            )}
          </Show>
          <h2 class="section">Storage peers</h2>
          <div class="block box">
            <p>
              Keep an encrypted copy on an always-on device so your other devices can sync at different times.
            </p>
            <small>Storage peers can’t read your habits.</small>
            <For each={group(false)}>{row}</For>
            <Show
              when={owner()}
              fallback={
                <Show when={!group(false).length}>
                  <small>Set up storage on the owner device.</small>
                </Show>
              }
            >
              <button class="ghost" disabled={!!sync.busy()} onClick={() => setSetup('storage')}>
                {group(false).length ? 'Add storage peer' : 'Set up storage peer'}
              </button>
            </Show>
          </div>
          <Show when={setup() === 'storage'}>
            <StorageSetup sync={sync} close={(key) => setSetup(key ? 'key' : undefined)} />
          </Show>
          <Show when={setup() === 'key'}>
            <BackupSheet sync={sync} initial="key" close={() => setSetup(undefined)} />
          </Show>
          <p class="sub hint">
            Experimental sync · Keep a trusted copy. Clearing site data removes this browser’s keys.
          </p>
        </div>
      </div>
    </main>
  )
}
